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
 * Order WebRTC video codecs for movie streaming. Chrome offers VP8 first, but VP8 is a software
 * encoder that cannot keep up with 1080p30 (bandwidth estimate collapses, viewer sees black or a
 * slideshow). H.264 is hardware-accelerated on Macs/phones and plays everywhere, so it goes first.
 * Retransmission/FEC helper codecs stay at the end; nothing is removed, so negotiation still falls
 * back to whatever the viewer supports.
 */
export function sortVideoCodecsForStreaming(codecs) {
  const rank = (c) => {
    const mime = String(c?.mimeType || '').toLowerCase();
    const fmtp = String(c?.sdpFmtpLine || '').toLowerCase();
    if (mime === 'video/h264') return fmtp.includes('packetization-mode=1') ? 0 : 1;
    if (mime === 'video/vp9') return 2;
    if (mime === 'video/vp8') return 3;
    if (mime === 'video/av1' || mime === 'video/h265') return 4;
    if (mime === 'video/rtx' || mime === 'video/red' || mime === 'video/ulpfec' || mime === 'video/flexfec-03') return 8;
    return 5;
  };
  return (codecs || [])
    .map((codec, index) => ({ codec, index }))
    .sort((a, b) => rank(a.codec) - rank(b.codec) || a.index - b.index)
    .map((entry) => entry.codec);
}

/** Apply the streaming codec order to a video transceiver. Safe no-op where unsupported. */
export function preferStreamingCodecs(transceiver, RtpReceiverCtor = globalThis.RTCRtpReceiver) {
  try {
    const caps = RtpReceiverCtor?.getCapabilities?.('video');
    if (!transceiver?.setCodecPreferences || !caps?.codecs?.length) return false;
    transceiver.setCodecPreferences(sortVideoCodecsForStreaming(caps.codecs));
    return true;
  } catch {
    return false;
  }
}

/**
 * Judge one viewer's outgoing video from two getStats() samples (outbound-rtp fields) taken
 * `seconds` apart while the movie is playing. Pure so it can be unit tested.
 *  - 'stalled': the encoder produced (almost) no frames: the viewer is looking at black/frozen video
 *  - 'starved': frames flow but the network allows very little (blurry / slideshow)
 *  - 'ok'
 */
export function assessStreamHealth(prev, cur, seconds, { playing = true } = {}) {
  if (!playing || !prev || !cur || !(seconds > 0)) return { status: 'ok', fps: 0, kbps: 0 };
  const fps = Math.max(0, (cur.framesEncoded - prev.framesEncoded) / seconds);
  const kbps = Math.max(0, ((cur.bytesSent - prev.bytesSent) * 8) / seconds / 1000);
  if (fps < 0.5) return { status: 'stalled', fps, kbps };
  if (cur.qualityLimitationReason === 'bandwidth' && kbps < 400) return { status: 'starved', fps, kbps };
  return { status: 'ok', fps, kbps };
}

/**
 * Judge what a VIEWER is receiving from two inbound-rtp samples ({ framesDecoded, bytesReceived })
 * taken `seconds` apart. `expectFrames` must be false whenever silence is legitimate (host paused the
 * movie, a static screen share, the viewer's tab is hidden), otherwise a paused movie would look
 * like a dead connection.
 *  - 'frozen' / reason 'no-data': nothing is arriving at all
 *  - 'frozen' / reason 'no-frames': bytes arrive but nothing is being decoded (decoder stuck)
 */
export function assessViewerStream(prev, cur, seconds, { expectFrames = true } = {}) {
  if (!expectFrames || !prev || !cur || !(seconds > 0)) return { status: 'ok', fps: 0, kbps: 0 };
  const fps = Math.max(0, (cur.framesDecoded - prev.framesDecoded) / seconds);
  const kbps = Math.max(0, ((cur.bytesReceived - prev.bytesReceived) * 8) / seconds / 1000);
  if (fps >= 0.3) return { status: 'ok', fps, kbps };
  return { status: 'frozen', reason: kbps < 8 ? 'no-data' : 'no-frames', fps, kbps };
}

/**
 * How long to wait before the next video recovery attempt (0 = first). Doubles each time so a truly
 * blocked network is not hammered with reconnects, capped at one minute.
 */
export function recoveryBackoffMs(attempt = 0) {
  const n = Math.max(0, Math.floor(Number(attempt) || 0));
  return Math.min(60_000, 6_000 * 2 ** n);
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
