/**
 * Inline SVG icon set (24x24, stroke style). Static, trusted markup only: never put user data here.
 * Icons inherit the button's text color through currentColor.
 */

const T10 =
  '<text x="12" y="15.6" font-size="7.5" font-weight="800" text-anchor="middle" fill="currentColor" stroke="none" font-family="system-ui, -apple-system, sans-serif">10</text>';
const SPEAKER = '<path d="M11 5 6 9H3v6h3l5 4z" fill="currentColor"/>';

const PATHS = {
  play: '<path d="M7 4.5v15l12.5-7.5z" fill="currentColor" stroke="none"/>',
  pause:
    '<rect x="6" y="4.5" width="4" height="15" rx="1" fill="currentColor" stroke="none"/><rect x="14" y="4.5" width="4" height="15" rx="1" fill="currentColor" stroke="none"/>',
  live: '<circle cx="12" cy="12" r="3.5" fill="currentColor" stroke="none"/><path d="M6.3 6.3a8 8 0 0 0 0 11.4M17.7 6.3a8 8 0 0 1 0 11.4"/>',
  back10: `<path d="M3.5 12a8.5 8.5 0 1 0 2.6-6.1"/><path d="M3 4v5h5"/>${T10}`,
  fwd10: `<path d="M20.5 12a8.5 8.5 0 1 1-2.6-6.1"/><path d="M21 4v5h-5"/>${T10}`,
  volume: `${SPEAKER}<path d="M15.5 8.5a5 5 0 0 1 0 7"/><path d="M18.5 5.5a9 9 0 0 1 0 13"/>`,
  volumeOff: `${SPEAKER}<path d="m16 9 5 6M21 9l-5 6"/>`,
  headphones:
    '<path d="M3.5 17v-5a8.5 8.5 0 0 1 17 0v5"/><path d="M20.5 18.5a2 2 0 0 1-2 2H17v-6h3.5zM3.5 18.5a2 2 0 0 0 2 2H7v-6H3.5z"/>',
  duck: '<path d="M9 5 5 8.5H2v7h3L9 19z" fill="currentColor"/><path d="M17 5v11"/><path d="m13.5 12.5 3.5 3.5 3.5-3.5"/>',
  mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3M8.5 21h7"/>',
  micOff:
    '<path d="M9 9v2a3 3 0 0 0 5.1 2.1M15 9.3V6a3 3 0 0 0-5.7-1.3"/><path d="M17.4 14A7 7 0 0 0 19 11M5 11a7 7 0 0 0 10.7 5.9M12 18v3M8.5 21h7"/><path d="m3 3 18 18"/>',
  fitContain: '<rect x="3" y="5" width="18" height="14" rx="2"/><rect x="7.5" y="8.5" width="9" height="7" rx="1"/>',
  fitCover: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M8 9.5 5.8 12 8 14.5M16 9.5l2.2 2.5-2.2 2.5"/>',
  chat: '<path d="M20.5 12a8.5 8.5 0 0 1-12.4 7.5L3.5 20.5l1.1-4.3A8.5 8.5 0 1 1 20.5 12z"/>',
  fullscreen: '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>',
  fullscreenExit: '<path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5"/>',
  bell: '<path d="M6 16v-5a6 6 0 1 1 12 0v5l2 2H4z"/><path d="M10 20.5a2 2 0 0 0 4 0"/>',
  bellOff: '<path d="M6 16v-5a6 6 0 0 1 1.2-3.6M10 5.3A6 6 0 0 1 18 11v4M18 18H4l2-2"/><path d="M10 20.5a2 2 0 0 0 4 0"/><path d="m3 3 18 18"/>',
  link: '<path d="M10 14a4.5 4.5 0 0 0 6.4 0l3-3a4.5 4.5 0 0 0-6.4-6.4l-1 1"/><path d="M14 10a4.5 4.5 0 0 0-6.4 0l-3 3a4.5 4.5 0 0 0 6.4 6.4l1-1"/>',
  share:
    '<circle cx="18" cy="5" r="2.5"/><circle cx="6" cy="12" r="2.5"/><circle cx="18" cy="19" r="2.5"/><path d="m8.2 10.8 7.6-4.4M8.2 13.2l7.6 4.4"/>',
  leave: '<path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3"/><path d="m10 8-4 4 4 4M6 12h10"/>',
  close: '<path d="M6 6l12 12M18 6 6 18"/>',
  film: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 4v16M17 4v16M3 9h4M3 15h4M17 9h4M17 15h4"/>',
  monitor: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>',
  stop: '<rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" stroke="none"/>',
  crown: '<path d="m3 8 4.5 4L12 5l4.5 7L21 8l-2 11H5z"/>',
  captions:
    '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M10.5 10.2a2.2 2.2 0 1 0 0 3.6M17.5 10.2a2.2 2.2 0 1 0 0 3.6"/>',
  cinema: '<path d="M20 14.5A8.5 8.5 0 1 1 9.5 4a6.8 6.8 0 0 0 10.5 10.5z"/>',
  smile:
    '<circle cx="12" cy="12" r="9"/><path d="M8.3 14a4.2 4.2 0 0 0 7.4 0"/><path d="M9 9.6h.01M15 9.6h.01" stroke-width="2.6"/>',
  minus: '<path d="M6 12h12"/>',
  plus: '<path d="M12 6v12M6 12h12"/>',
  trash:
    '<path d="M4 7h16M10 11v6M14 11v6"/><path d="M6 7l1 13h10l1-13M9 7V4h6v3"/>',
};

const SVG_OPEN =
  '<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">';

export function createIcon(name) {
  const tpl = document.createElement('template');
  tpl.innerHTML = `${SVG_OPEN}${PATHS[name] || ''}</svg>`;
  return tpl.content.firstChild;
}

/**
 * Put an icon (and optional visible text) on a button. `label` is what screen readers announce,
 * `title` is the hover tooltip. Child elements marked data-keep (e.g. an unread badge) survive.
 */
export function setIcon(btn, name, label, { title = label, text = '' } = {}) {
  if (!btn) return;
  const keep = Array.from(btn.children).filter((el) => el.hasAttribute('data-keep'));
  const nodes = [createIcon(name)];
  if (text) {
    const span = document.createElement('span');
    span.className = 'btn-text';
    span.textContent = text;
    nodes.push(span);
  }
  btn.replaceChildren(...nodes, ...keep);
  btn.setAttribute('aria-label', label);
  btn.title = title;
  btn.dataset.icon = name;
  btn.classList.add('has-icon');
  btn.classList.toggle('icon-only', !text);
}

export const ICON_NAMES = Object.keys(PATHS);
