/**
 * Pure helpers for microphone / voice quality. No DOM access so they can be unit tested in Node.
 */

export const VOICE_MAX_BITRATE_BPS = 40_000;

/** getUserMedia audio constraints tuned for speech: mono, 48 kHz, low latency, full processing. */
export function buildMicConstraints(deviceId) {
  const audio = {
    channelCount: { ideal: 1 },
    sampleRate: { ideal: 48000 },
    sampleSize: { ideal: 16 },
    latency: { ideal: 0.02 },
    echoCancellation: { ideal: true },
    noiseSuppression: { ideal: true },
    autoGainControl: { ideal: true },
  };
  if (deviceId) audio.deviceId = { exact: deviceId };
  return { audio, video: false };
}

/**
 * getDisplayMedia options for sharing a screen/tab to friends.
 * `restrictOwnAudio` (Chrome 141+) removes THIS page's audio (your friends' voices) from captured
 * system audio, which is what stops them hearing themselves echoed back through the movie stream.
 * Browsers ignore constraints they do not know, so it is safe to always send.
 */
export function buildDisplayMediaOptions() {
  return {
    video: {
      frameRate: { ideal: 30, max: 60 },
      width: { ideal: 1920 },
      height: { ideal: 1080 },
    },
    audio: {
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
      channelCount: 2,
      restrictOwnAudio: true,
    },
    selfBrowserSurface: 'exclude', // never offer this tab: it causes a hall of mirrors
    surfaceSwitching: 'include',
    systemAudio: 'include',
  };
}

/**
 * Decide whether the audio from a screen share is safe to send to friends.
 *  - a browser TAB only contains that tab's sound: always safe
 *  - a window/screen contains ALL computer sound, including friends' voices coming out of the host's
 *    speakers: only safe when the browser confirms it filtered this page's audio out
 * @returns {{keep: boolean, reason: 'none'|'tab'|'filtered'|'unfiltered'}}
 */
export function evaluateDisplayAudio(videoSettings, audioSettings) {
  if (!audioSettings) return { keep: false, reason: 'none' };
  if (videoSettings?.displaySurface === 'browser') return { keep: true, reason: 'tab' };
  if (audioSettings.restrictOwnAudio === true) return { keep: true, reason: 'filtered' };
  return { keep: false, reason: 'unfiltered' };
}

function mergeFmtp(existing, updates) {
  const map = new Map();
  for (const part of existing.split(';')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) map.set(trimmed, null);
    else map.set(trimmed.slice(0, eq), trimmed.slice(eq + 1));
  }
  for (const [key, value] of Object.entries(updates)) map.set(key, String(value));
  return Array.from(map.entries())
    .map(([k, v]) => (v === null ? k : `${k}=${v}`))
    .join(';');
}

/**
 * Rewrite the Opus fmtp line of a *voice* SDP for clear, bandwidth-friendly speech:
 * mono, in-band FEC (survives packet loss), DTX (silence costs ~nothing), capped bitrate.
 * Leaves SDP untouched when there is no Opus codec. Never used for the movie stream.
 */
export function tuneVoiceSdp(sdp, maxBitrateBps = VOICE_MAX_BITRATE_BPS) {
  if (typeof sdp !== 'string' || !sdp) return sdp;
  const eol = sdp.includes('\r\n') ? '\r\n' : '\n';
  const lines = sdp.split(eol);

  const opusPts = [];
  for (const line of lines) {
    const m = line.match(/^a=rtpmap:(\d+) opus\/48000(?:\/2)?$/i);
    if (m) opusPts.push(m[1]);
  }
  if (opusPts.length === 0) return sdp;

  const updates = {
    minptime: 10,
    useinbandfec: 1,
    usedtx: 1,
    stereo: 0,
    'sprop-stereo': 0,
    maxaveragebitrate: Math.max(8000, Math.round(maxBitrateBps)),
    maxplaybackrate: 48000,
  };

  const out = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    out.push(line);

    const rtpmap = line.match(/^a=rtpmap:(\d+) opus\//i);
    if (!rtpmap || !opusPts.includes(rtpmap[1])) continue;
    const pt = rtpmap[1];

    const hasFmtp = lines.some((l) => l.startsWith(`a=fmtp:${pt} `));
    if (!hasFmtp) {
      out.push(`a=fmtp:${pt} ${mergeFmtp('', updates)}`);
    }
  }

  return out
    .map((line) => {
      const m = line.match(/^a=fmtp:(\d+) (.*)$/);
      if (m && opusPts.includes(m[1])) return `a=fmtp:${m[1]} ${mergeFmtp(m[2], updates)}`;
      return line;
    })
    .join(eol);
}

/** RMS level of unsigned-byte time-domain samples (128 = silence) in dBFS (about -100..0). */
export function computeRmsDb(samples) {
  if (!samples || samples.length === 0) return -100;
  let sumSquares = 0;
  for (let i = 0; i < samples.length; i += 1) {
    const v = (samples[i] - 128) / 128;
    sumSquares += v * v;
  }
  const rms = Math.sqrt(sumSquares / samples.length);
  if (rms <= 0) return -100;
  return Math.max(-100, 20 * Math.log10(rms));
}

/** Map dBFS onto a 0..1 meter position (-60 dB = empty, -6 dB = full). */
export function levelToMeter(db) {
  if (!Number.isFinite(db)) return 0;
  const clamped = Math.min(-6, Math.max(-60, db));
  return (clamped + 60) / 54;
}

/**
 * Voice activity detector with an adaptive noise floor and a hold time.
 * - The noise floor tracks the quiet level of the room (slowly rises, quickly falls) so a
 *   fan or keyboard doesn't register as speech, and a quiet mic still works.
 * - Speech starts when level exceeds floor + startMarginDb, and only ends after the level
 *   has stayed under floor + stopMarginDb for holdMs, which stops flicker between words.
 */
export function createSpeakingDetector({
  startMarginDb = 9,
  stopMarginDb = 5,
  holdMs = 450,
  minFloorDb = -75,
  maxFloorDb = -40,
  absoluteMinDb = -52,
} = {}) {
  let floorDb = -62;
  let speaking = false;
  let lastLoudAt = 0;

  return {
    update(levelDb, nowMs) {
      const level = Number.isFinite(levelDb) ? levelDb : -100;

      if (!speaking) {
        // Learn the room: fall fast toward quiet, creep up slowly toward sustained noise.
        const rate = level < floorDb ? 0.3 : 0.02;
        floorDb += (level - floorDb) * rate;
        floorDb = Math.min(maxFloorDb, Math.max(minFloorDb, floorDb));
      }

      const startAt = Math.max(absoluteMinDb, floorDb + startMarginDb);
      const stopAt = Math.max(absoluteMinDb - 3, floorDb + stopMarginDb);

      if (!speaking) {
        if (level >= startAt) {
          speaking = true;
          lastLoudAt = nowMs;
        }
      } else if (level >= stopAt) {
        lastLoudAt = nowMs;
      } else if (nowMs - lastLoudAt >= holdMs) {
        speaking = false;
      }

      return speaking;
    },
    get speaking() {
      return speaking;
    },
    get noiseFloorDb() {
      return floorDb;
    },
    reset() {
      speaking = false;
      lastLoudAt = 0;
      floorDb = -62;
    },
  };
}

/** Pick a sensible fallback input device id after the selected one disappeared. */
export function pickFallbackDevice(devices, preferredId) {
  const inputs = (devices || []).filter((d) => d.kind === 'audioinput' && d.deviceId);
  if (inputs.length === 0) return '';
  if (preferredId && inputs.some((d) => d.deviceId === preferredId)) return preferredId;
  return (inputs.find((d) => d.deviceId === 'default') || inputs[0]).deviceId;
}
