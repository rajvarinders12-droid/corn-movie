/**
 * ICE / relay helpers shared by the browser and the server. No DOM access, so they run in Node tests.
 */

const STUN_ONLY_DEFAULTS = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun.cloudflare.com:3478' },
];

export function isTurnUrl(url) {
  return typeof url === 'string' && /^turns?:/i.test(url.trim());
}

/**
 * Accepts every shape ICE config comes in (array, {iceServers: array}, {iceServers: object},
 * or a single server object) and returns a clean array of {urls, username?, credential?}.
 */
export function normalizeIceServers(payload) {
  let list = payload;
  if (list && !Array.isArray(list) && typeof list === 'object') {
    list = 'iceServers' in list ? list.iceServers : [list];
  }
  if (list && !Array.isArray(list) && typeof list === 'object') list = [list];
  if (!Array.isArray(list)) return [];

  const out = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const urls = (Array.isArray(item.urls) ? item.urls : [item.urls]).filter(
      (u) => typeof u === 'string' && /^(stuns?|turns?):/i.test(u.trim())
    );
    if (urls.length === 0) continue;
    const server = { urls: urls.length === 1 ? urls[0] : urls };
    if (urls.some(isTurnUrl)) {
      // A TURN entry without credentials can never work: skip it rather than slow ICE down
      if (typeof item.username !== 'string' || typeof item.credential !== 'string') continue;
      server.username = item.username;
      server.credential = item.credential;
    }
    out.push(server);
  }
  return out;
}

/** Merge lists, keeping first occurrence of each distinct server. */
export function mergeIceServers(...lists) {
  const seen = new Set();
  const out = [];
  for (const list of lists) {
    for (const server of normalizeIceServers(list)) {
      const key = JSON.stringify([server.urls, server.username || '']);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(server);
    }
  }
  return out;
}

export function hasRelayServer(iceServers) {
  return normalizeIceServers(iceServers).some((s) =>
    (Array.isArray(s.urls) ? s.urls : [s.urls]).some(isTurnUrl)
  );
}

/** Ask the site for TURN credentials (Vercel function or Node server). Never throws. */
export async function fetchRemoteIceServers(fetchFn, urls = ['./api/ice', './api/ice-config'], timeoutMs = 2500) {
  for (const url of urls) {
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
    try {
      const res = await fetchFn(url, { cache: 'no-store', signal: controller?.signal });
      if (!res.ok) continue;
      const servers = normalizeIceServers(await res.json());
      if (servers.length > 0) return servers;
    } catch {
      // try the next endpoint
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
  return [];
}

/**
 * Does a relay candidate actually come back from the configured TURN servers?
 * Resolves { relay: boolean } and never rejects. PeerConnectionCtor is injectable for tests.
 */
export async function probeRelay(iceServers, PeerConnectionCtor, timeoutMs = 6000) {
  if (!PeerConnectionCtor) return { relay: false, error: 'no-webrtc' };
  const servers = normalizeIceServers(iceServers).filter((s) =>
    (Array.isArray(s.urls) ? s.urls : [s.urls]).some(isTurnUrl)
  );
  if (servers.length === 0) return { relay: false, error: 'no-turn-configured' };

  let pc;
  try {
    pc = new PeerConnectionCtor({ iceServers: servers, iceTransportPolicy: 'relay' });
    return await new Promise((resolve) => {
      let done = false;
      const finish = (relay) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve({ relay });
      };
      const timer = setTimeout(() => finish(false), timeoutMs);
      pc.onicecandidate = (e) => {
        if (e.candidate && /\btyp relay\b/.test(e.candidate.candidate || '')) finish(true);
        else if (!e.candidate) finish(false);
      };
      pc.createDataChannel('probe');
      pc.createOffer().then((o) => pc.setLocalDescription(o)).catch(() => finish(false));
    });
  } catch {
    return { relay: false, error: 'probe-failed' };
  } finally {
    try { pc?.close(); } catch {}
  }
}

export { STUN_ONLY_DEFAULTS };
