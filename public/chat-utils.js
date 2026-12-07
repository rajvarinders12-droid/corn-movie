/**
 * Pure chat helpers (no DOM) so they are unit testable. Rendering is done with DOM nodes in
 * app.js, never innerHTML, so message text can never inject markup.
 */

export const GROUP_WINDOW_MS = 2 * 60 * 1000;

const URL_RE = /\bhttps?:\/\/[^\s<>"'`]+/gi;
const PLAIN_TRAILING = new Set(['.', ',', '!', '?', ';', ':']);
const CLOSERS = { ')': '(', ']': '[', '}': '{' };

/** Drop sentence punctuation and unbalanced closing brackets from the end of a matched URL. */
function trimUrlEnd(url) {
  let end = url.length;
  while (end > 0) {
    const ch = url[end - 1];
    if (PLAIN_TRAILING.has(ch)) {
      end -= 1;
    } else if (CLOSERS[ch]) {
      const slice = url.slice(0, end);
      const opens = slice.split(CLOSERS[ch]).length - 1;
      const closes = slice.split(ch).length - 1;
      if (closes > opens) end -= 1;
      else break;
    } else {
      break;
    }
  }
  return url.slice(0, end);
}

/** Only http(s) URLs are ever linkified; javascript:, data: etc. are left as plain text. */
export function isSafeHttpUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Split message text into text/link segments.
 * @returns {Array<{type: 'text'|'link', text: string, href?: string}>}
 */
export function linkify(text) {
  const input = typeof text === 'string' ? text : '';
  const segments = [];
  let lastIndex = 0;

  for (const match of input.matchAll(URL_RE)) {
    const start = match.index;
    // "see https://x.com/a)." -> link is https://x.com/a ; wikipedia-style (x) parens are kept
    const raw = trimUrlEnd(match[0]);

    if (!isSafeHttpUrl(raw)) continue;

    if (start > lastIndex) segments.push({ type: 'text', text: input.slice(lastIndex, start) });
    segments.push({ type: 'link', text: raw, href: raw });
    lastIndex = start + raw.length;
  }

  if (lastIndex < input.length) segments.push({ type: 'text', text: input.slice(lastIndex) });
  if (segments.length === 0) segments.push({ type: 'text', text: input });
  return segments;
}

/** True when `msg` should visually continue the previous bubble from the same sender. */
export function shouldGroup(prev, msg, windowMs = GROUP_WINDOW_MS) {
  if (!prev || !msg) return false;
  if (prev.system || msg.system) return false;
  if (!prev.senderId || prev.senderId !== msg.senderId) return false;
  const gap = (msg.timestamp || 0) - (prev.timestamp || 0);
  return gap >= 0 && gap <= windowMs;
}

/** "Alex is typing...", "Alex and Sam are typing...", "3 people are typing..." */
/**
 * Stable 0-359 hue for a person's name, so their avatar and chat name keep the same color on every
 * screen without anyone having to pick one. Case/whitespace-insensitive.
 */
export function avatarHue(name) {
  const key = String(name ?? '').trim().toLowerCase();
  let hash = 7;
  for (let i = 0; i < key.length; i += 1) hash = (hash * 31 + key.charCodeAt(i)) >>> 0;
  return hash % 360;
}

export function typingLabel(names) {
  const list = (names || []).filter(Boolean);
  if (list.length === 0) return '';
  if (list.length === 1) return `${list[0]} is typing...`;
  if (list.length === 2) return `${list[0]} and ${list[1]} are typing...`;
  return `${list.length} people are typing...`;
}

/** Does `text` @mention `name`? Case-insensitive, whole-word, name may contain spaces. */
export function mentionsName(text, name) {
  if (typeof text !== 'string' || typeof name !== 'string' || !name.trim()) return false;
  const escaped = name.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|\\s)@${escaped}(?![\\w])`, 'i').test(text);
}
