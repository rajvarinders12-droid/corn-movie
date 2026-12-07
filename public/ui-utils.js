/** Pure UI helpers (no DOM) so they can be unit tested. */

/**
 * Average colour of an RGBA pixel buffer `width` pixels wide (e.g. canvas getImageData().data).
 * Optionally only the columns [x0, x1).
 */
export function averageRgb(data, width, x0 = 0, x1 = width) {
  if (!data?.length || !(width > 0)) return [0, 0, 0];
  const rows = Math.floor(data.length / 4 / width);
  let r = 0;
  let g = 0;
  let b = 0;
  let count = 0;
  for (let y = 0; y < rows; y += 1) {
    for (let x = x0; x < x1; x += 1) {
      const i = (y * width + x) * 4;
      r += data[i];
      g += data[i + 1];
      b += data[i + 2];
      count += 1;
    }
  }
  if (!count) return [0, 0, 0];
  return [Math.round(r / count), Math.round(g / count), Math.round(b / count)];
}

/**
 * A soft version of a frame colour for the glow behind the picture: dimmed so a white frame never
 * blinds people in a dark room, and lifted a little so a black frame doesn't look dead.
 */
export function toAmbientCss([r, g, b] = [0, 0, 0], strength = 0.55) {
  const k = Math.max(0, Math.min(1, strength));
  const f = (v) => Math.round(Math.max(0, Math.min(255, Number(v) || 0)) * k);
  return `rgb(${f(r)}, ${f(g)}, ${f(b)})`;
}

export const MAX_RECENT_ROOMS = 4;
const ROOM_ID_RE = /^[A-Z0-9_-]{3,16}$/;

/** Newest-first, de-duplicated list of rooms the user joined lately. Junk entries are dropped. */
export function addRecentRoom(list, roomId, now = Date.now(), max = MAX_RECENT_ROOMS) {
  const clean = Array.isArray(list)
    ? list.filter((r) => r && typeof r.id === 'string' && ROOM_ID_RE.test(r.id) && Number.isFinite(r.at))
    : [];
  const id = String(roomId ?? '').toUpperCase();
  if (!ROOM_ID_RE.test(id)) return clean.slice(0, max);
  return [{ id, at: now }, ...clean.filter((r) => r.id !== id)].slice(0, max);
}

/** Short "5 min ago" style label for the recent-rooms chips. */
export function timeAgoLabel(at, now = Date.now()) {
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} d ago`;
}
