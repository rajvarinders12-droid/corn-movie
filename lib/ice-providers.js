/**
 * Resolve ICE servers (STUN + TURN) from environment variables, so TURN secrets never live in the
 * repo or the browser bundle. Used by the Vercel function (api/ice.js) and the Node server.
 *
 * Supported providers (set the variables in Vercel / your host):
 *   Cloudflare Realtime TURN : CLOUDFLARE_TURN_KEY_ID + CLOUDFLARE_TURN_API_TOKEN
 *   Metered.ca               : METERED_APP_NAME (the <name> in <name>.metered.live) + METERED_API_KEY
 *   Any TURN server          : TURN_URL (comma separated ok) + TURN_USERNAME + TURN_CREDENTIAL
 */
import { mergeIceServers, normalizeIceServers, hasRelayServer, STUN_ONLY_DEFAULTS } from '../public/network-utils.js';

const CACHE_MS = 5 * 60 * 1000;
let cache = null;

async function fromCloudflare(env, fetchFn) {
  const keyId = env.CLOUDFLARE_TURN_KEY_ID;
  const token = env.CLOUDFLARE_TURN_API_TOKEN;
  if (!keyId || !token) return null;
  const res = await fetchFn(
    `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(keyId)}/credentials/generate-ice-servers`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ttl: 86400 }),
    }
  );
  if (!res.ok) throw new Error(`Cloudflare TURN responded ${res.status}`);
  // Response shape is {iceServers: [...]} (or a single object): normalizeIceServers accepts both
  return { source: 'cloudflare', servers: normalizeIceServers(await res.json()) };
}

async function fromMetered(env, fetchFn) {
  const app = env.METERED_APP_NAME;
  const key = env.METERED_API_KEY;
  if (!app || !key) return null;
  const res = await fetchFn(
    `https://${encodeURIComponent(app)}.metered.live/api/v1/turn/credentials?apiKey=${encodeURIComponent(key)}`
  );
  if (!res.ok) throw new Error(`Metered TURN responded ${res.status}`);
  return { source: 'metered', servers: normalizeIceServers(await res.json()) };
}

function fromManual(env) {
  if (!env.TURN_URL) return null;
  const urls = String(env.TURN_URL).split(',').map((u) => u.trim()).filter(Boolean);
  return {
    source: 'manual',
    servers: normalizeIceServers([
      { urls, username: env.TURN_USERNAME || '', credential: env.TURN_CREDENTIAL || '' },
    ]),
  };
}

/**
 * @returns {Promise<{iceServers: object[], relay: boolean, sources: string[]}>}
 * A failing provider is skipped (and logged) so a bad key never takes the whole site down.
 */
export async function resolveIceServers(env = process.env, fetchFn = globalThis.fetch, { useCache = true } = {}) {
  if (useCache && cache && Date.now() - cache.at < CACHE_MS) return cache.value;

  const lists = [STUN_ONLY_DEFAULTS];
  const sources = [];
  for (const provider of [fromCloudflare, fromMetered, async (e) => fromManual(e)]) {
    try {
      const result = await provider(env, fetchFn);
      if (result && result.servers.length > 0) {
        lists.push(result.servers);
        sources.push(result.source);
      }
    } catch (err) {
      console.warn('[ice] provider failed:', err?.message || err);
    }
  }

  const iceServers = mergeIceServers(...lists);
  const value = { iceServers, relay: hasRelayServer(iceServers), sources };
  if (useCache) cache = { at: Date.now(), value };
  return value;
}

export function clearIceCache() {
  cache = null;
}
