/**
 * Subtitle helpers. Pure functions (no DOM) so they can be unit tested.
 *
 * Flow: the host parses an .srt/.vtt file, works out which cue is on screen from the movie's
 * current time, and sends only that cue's text to viewers over a WebRTC data channel. Viewers
 * never parse files or trust markup: they get plain text and render it with textContent.
 */

export const MAX_SUBTITLE_BYTES = 3 * 1024 * 1024;
export const MAX_CUES = 20000;
export const MAX_CUE_CHARS = 400;
const MAX_MESSAGE_TEXT = MAX_CUE_CHARS * 3; // a few overlapping cues can show at once
const OVERLAP_LOOKBACK = 6;

const ENTITIES = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&apos;': "'", '&nbsp;': ' ' };

/** "00:01:02,500" (SRT) or "01:02.500" (VTT, hours optional) -> seconds. NaN when malformed. */
export function parseTimestamp(value) {
  const m = /^(?:(\d+):)?(\d{1,2}):(\d{2})[.,](\d{1,3})$/.exec(String(value ?? '').trim());
  if (!m) return NaN;
  const hours = Number(m[1] || 0);
  return hours * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4].padEnd(3, '0')) / 1000;
}

/** Strip styling tags / positioning codes and decode a few entities. Output is plain text. */
export function cleanCueText(raw) {
  const text = String(raw ?? '')
    .replace(/\{\\[^}]*\}/g, '') // {\an8} style override codes
    .replace(/<[^>]*>/g, '') // <i>, <b>, <font ...>, <c.yellow>, <00:00:01.000>
    .replace(/&(?:amp|lt|gt|quot|apos|nbsp|#39);/g, (e) => ENTITIES[e]);
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .join('\n')
    .slice(0, MAX_CUE_CHARS);
}

/** Parse SRT or WebVTT text into time-sorted cues: [{ start, end, text }] (seconds). */
export function parseSubtitles(raw) {
  const text = String(raw ?? '')
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n');
  const cues = [];

  for (const block of text.split(/\n{2,}/)) {
    const lines = block.split('\n');
    const timingIndex = lines.findIndex((line) => line.includes('-->'));
    if (timingIndex === -1) continue; // WEBVTT header, NOTE / STYLE blocks, stray numbers
    const [left, right = ''] = lines[timingIndex].split('-->');
    const start = parseTimestamp(left);
    const end = parseTimestamp(right.trim().split(/\s+/)[0]); // VTT may add "align:start ..."
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;
    const body = cleanCueText(lines.slice(timingIndex + 1).join('\n'));
    if (!body) continue;
    cues.push({ start, end, text: body });
    if (cues.length >= MAX_CUES) break;
  }

  return cues.sort((a, b) => a.start - b.start);
}

/**
 * Text that should be on screen at `time` ('' when nothing is). Binary search, so it is cheap
 * enough to call several times a second on a 2 hour movie. Overlapping cues are stacked.
 */
export function activeSubtitleText(cues, time) {
  if (!Array.isArray(cues) || cues.length === 0 || !Number.isFinite(time)) return '';
  let lo = 0;
  let hi = cues.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (cues[mid].start <= time) {
      found = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  if (found === -1) return '';

  const active = [];
  for (let i = found; i >= 0 && i > found - OVERLAP_LOOKBACK; i -= 1) {
    if (cues[i].end > time && !active.includes(cues[i].text)) active.unshift(cues[i].text);
  }
  return active.join('\n');
}

/**
 * Decode subtitle file bytes. Most files are UTF-8; many older ones are Windows-1252 (Western
 * European accents), which would show as garbage if forced through UTF-8.
 */
export function decodeSubtitleBuffer(buffer) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    return new TextDecoder('windows-1252').decode(buffer);
  }
}

/* ---- data channel messages (host -> viewers) ---- */

/** {t:'cue', text} shows (or, with '', clears) a cue. {t:'subs', name} announces/withdraws a track. */
export function encodeSubMessage(message) {
  return JSON.stringify(message);
}

/** Validate anything that arrives from the network. Returns null for junk. */
export function decodeSubMessage(raw) {
  let data;
  try {
    data = JSON.parse(typeof raw === 'string' ? raw : '');
  } catch {
    return null;
  }
  if (!data || typeof data !== 'object') return null;
  if (data.t === 'cue' && typeof data.text === 'string') {
    return { t: 'cue', text: data.text.slice(0, MAX_MESSAGE_TEXT) };
  }
  if (data.t === 'subs') {
    return { t: 'subs', name: typeof data.name === 'string' ? data.name.slice(0, 80) : '' };
  }
  return null;
}
