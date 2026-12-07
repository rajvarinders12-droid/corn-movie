export const MAX_STREAM_WIDTH = 1920;
export const MAX_STREAM_HEIGHT = 1080;
export const DEFAULT_CAPTURE_FPS = 30;

/**
 * Compute WebRTC downscale factor so outgoing video never exceeds 1080p.
 * Falls back to the <video> element's decoded dimensions when track.getSettings()
 * hasn't populated width/height yet (common for HTMLVideoElement.captureStream).
 */
export function computeStreamDownscaleFactor({
  trackSettings,
  videoWidth = 0,
  videoHeight = 0,
  maxWidth = MAX_STREAM_WIDTH,
  maxHeight = MAX_STREAM_HEIGHT,
} = {}) {
  const width = trackSettings?.width || videoWidth || 0;
  const height = trackSettings?.height || videoHeight || 0;
  if (!width || !height) return 1;
  return Math.max(1, width / maxWidth, height / maxHeight);
}

/**
 * Use 'balanced' degradation while file-streaming at <= 8 Mbps so Chromium's
 * software encoder can shed load instead of hitting OOM / STATUS_BREAKPOINT.
 */
export function chooseDegradationPreference({ sourceMode, maxBitrateBps = 8_000_000 } = {}) {
  if (sourceMode === 'file' && maxBitrateBps <= 8_000_000) {
    return 'balanced';
  }
  return 'maintain-resolution';
}

/**
 * Build a safe ffmpeg command for converting problematic movie files into
 * browser-friendly H.264/AAC .mp4 (or fast audio-only remux when already H.264).
 */
export function buildFfmpegFixCommand(fileName = 'movie.mkv', { reencodeVideo = false } = {}) {
  const clean = String(fileName || 'movie.mkv').replace(/["\\$`]/g, '');
  const base = clean.replace(/\.[^.]+$/, '') || 'movie';
  if (reencodeVideo) {
    return `ffmpeg -i "${clean}" -map 0:v:0 -map 0:a:0? -vf "scale='min(1920,iw)':-2" -c:v libx264 -preset veryfast -crf 20 -pix_fmt yuv420p -c:a aac -b:a 192k -movflags +faststart "${base}-web.mp4"`;
  }
  return `ffmpeg -i "${clean}" -map 0:v:0 -map 0:a:0? -c:v copy -c:a aac -b:a 192k -movflags +faststart "${base}-aac.mp4"`;
}

/**
 * Detect containers and codecs known to play silently or crash Chromium's
 * captureStream() pipeline (notably .mkv with x265/HEVC + Dolby DDP/AC3/DTS).
 */
export function inspectMovieFileRisk(fileName = '') {
  const lower = String(fileName || '').toLowerCase();
  const isRiskyContainer = /\.(mkv|avi|ts|m2ts)$/i.test(lower);
  const isHevc = /(x265|h\.?265|hevc)/i.test(lower);
  const hasSurroundAudio = /(ddp|dd\+|e-?ac-?3|ac3|dts|truehd)/i.test(lower);

  const ffmpegCommand = buildFfmpegFixCommand(fileName, { reencodeVideo: isHevc });

  let warningText = '';
  if (isHevc || (isRiskyContainer && hasSurroundAudio)) {
    warningText =
      `Heads up: "${fileName}" looks like an ${isHevc ? 'x265/HEVC ' : ''}${hasSurroundAudio ? 'Dolby/DTS ' : ''}file. ` +
      'Browsers often have no sound or crash on this format. Best option: play it in VLC and use "Share Screen / Tab" (Entire Screen + Share audio), or convert it with the command below:';
  } else if (isRiskyContainer) {
    warningText =
      `Loaded "${fileName}". Note: .mkv/.avi files with AC3/DTS audio often play without sound in browsers. If there's no sound or instability, play it in VLC + "Share Screen / Tab" or convert it below:`;
  }

  return {
    isRiskyContainer,
    isHevc,
    hasSurroundAudio,
    ffmpegCommand,
    warningText,
  };
}

/**
 * Capture a video stream at a capped frame rate so bursts don't overwhelm WebRTC.
 */
export function captureVideoSafely(videoEl, fps = DEFAULT_CAPTURE_FPS) {
  const captureFn = videoEl?.captureStream || videoEl?.mozCaptureStream;
  if (!captureFn) return null;
  try {
    return captureFn.call(videoEl, fps);
  } catch {
    return captureFn.call(videoEl);
  }
}
