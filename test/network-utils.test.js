import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeIceServers,
  mergeIceServers,
  hasRelayServer,
  fetchRemoteIceServers,
  probeRelay,
} from '../public/network-utils.js';
import { resolveIceServers, clearIceCache } from '../lib/ice-providers.js';

const TURN = { urls: ['stun:t.example:3478', 'turn:t.example:3478?transport=udp'], username: 'u', credential: 'p' };

test('normalizeIceServers accepts arrays, {iceServers: []}, {iceServers: {}} and single objects', () => {
  assert.equal(normalizeIceServers([TURN]).length, 1);
  assert.equal(normalizeIceServers({ iceServers: [TURN] }).length, 1);
  assert.equal(normalizeIceServers({ iceServers: TURN }).length, 1);
  assert.equal(normalizeIceServers(TURN).length, 1);
  assert.deepEqual(normalizeIceServers(null), []);
  assert.deepEqual(normalizeIceServers('nope'), []);
});

test('normalizeIceServers drops junk: bad schemes, empty urls, TURN without credentials', () => {
  const out = normalizeIceServers([
    { urls: 'http://evil.example' },
    { urls: [] },
    { urls: 'turn:nocreds.example:3478' },
    { urls: 'stun:ok.example:3478' },
    null,
    { urls: 'turn:ok.example:3478', username: 'a', credential: 'b' },
  ]);
  assert.deepEqual(out, [
    { urls: 'stun:ok.example:3478' },
    { urls: 'turn:ok.example:3478', username: 'a', credential: 'b' },
  ]);
});

test('mergeIceServers de-duplicates and hasRelayServer detects TURN', () => {
  const stun = { urls: 'stun:a.example:3478' };
  assert.equal(mergeIceServers([stun], [stun], [TURN]).length, 2);
  assert.equal(hasRelayServer([stun]), false);
  assert.equal(hasRelayServer([stun, TURN]), true);
  assert.equal(hasRelayServer([{ urls: 'turns:a.example:443?transport=tcp', username: 'u', credential: 'p' }]), true);
});

test('fetchRemoteIceServers tries the next endpoint and never throws', async () => {
  const calls = [];
  const fetchFn = async (url) => {
    calls.push(url);
    if (url === './api/ice') throw new Error('404 / offline');
    return { ok: true, json: async () => ({ iceServers: [TURN] }) };
  };
  const servers = await fetchRemoteIceServers(fetchFn);
  assert.deepEqual(calls, ['./api/ice', './api/ice-config']);
  assert.equal(servers.length, 1);

  assert.deepEqual(await fetchRemoteIceServers(async () => ({ ok: false })), []);
  assert.deepEqual(await fetchRemoteIceServers(async () => { throw new Error('x'); }), []);
});

function fakePeerConnection(candidates) {
  return class FakePC {
    constructor(config) { this.config = config; FakePC.last = this; }
    createDataChannel() {}
    async createOffer() { return {}; }
    async setLocalDescription() {
      queueMicrotask(() => {
        for (const c of candidates) this.onicecandidate?.({ candidate: c });
        this.onicecandidate?.({ candidate: null });
      });
    }
    close() { FakePC.closed = true; }
  };
}

test('probeRelay is true only when a relay candidate comes back, and uses relay-only policy', async () => {
  const Working = fakePeerConnection([{ candidate: 'candidate:1 1 udp 1 1.2.3.4 5 typ relay raddr 0.0.0.0' }]);
  assert.deepEqual(await probeRelay([TURN], Working, 500), { relay: true });
  assert.equal(Working.last.config.iceTransportPolicy, 'relay');
  assert.equal(Working.closed, true);

  const Dead = fakePeerConnection([{ candidate: 'candidate:1 1 udp 1 10.0.0.2 5 typ host' }]);
  assert.deepEqual(await probeRelay([TURN], Dead, 500), { relay: false });
});

test('probeRelay reports unconfigured / unsupported cases without throwing', async () => {
  assert.equal((await probeRelay([{ urls: 'stun:a.example' }], fakePeerConnection([]), 100)).error, 'no-turn-configured');
  assert.equal((await probeRelay([TURN], undefined, 100)).error, 'no-webrtc');
});

test('resolveIceServers: STUN only when nothing is configured', async () => {
  clearIceCache();
  const r = await resolveIceServers({}, async () => { throw new Error('should not be called'); }, { useCache: false });
  assert.equal(r.relay, false);
  assert.deepEqual(r.sources, []);
  assert.ok(r.iceServers.length >= 1);
});

test('resolveIceServers: Cloudflare provider posts a bearer-authenticated request and parses the result', async () => {
  let seen;
  const fetchFn = async (url, init) => {
    seen = { url, init };
    return { ok: true, json: async () => ({ iceServers: { urls: ['turn:turn.cloudflare.com:3478?transport=udp'], username: 'cfuser', credential: 'cfpass' } }) };
  };
  const r = await resolveIceServers(
    { CLOUDFLARE_TURN_KEY_ID: 'key123', CLOUDFLARE_TURN_API_TOKEN: 'secret' },
    fetchFn,
    { useCache: false }
  );
  assert.match(seen.url, /turn\/keys\/key123\/credentials\/generate-ice-servers$/);
  assert.equal(seen.init.method, 'POST');
  assert.equal(seen.init.headers.Authorization, 'Bearer secret');
  assert.equal(r.relay, true);
  assert.deepEqual(r.sources, ['cloudflare']);
  assert.ok(r.iceServers.some((s) => s.username === 'cfuser'));
  assert.ok(!JSON.stringify(r).includes('secret'), 'the API token is never sent to the browser');
});

test('resolveIceServers: Metered provider and manual TURN_URL both work, and a failing provider is skipped', async () => {
  const fetchFn = async (url) => {
    if (url.includes('metered.live')) {
      return { ok: true, json: async () => [{ urls: 'turn:global.relay.metered.ca:80', username: 'mu', credential: 'mp' }] };
    }
    return { ok: false, status: 500 };
  };
  const r = await resolveIceServers(
    {
      METERED_APP_NAME: 'myapp',
      METERED_API_KEY: 'k',
      CLOUDFLARE_TURN_KEY_ID: 'bad',
      CLOUDFLARE_TURN_API_TOKEN: 'bad',
      TURN_URL: 'turn:own.example:3478, turns:own.example:443?transport=tcp',
      TURN_USERNAME: 'me',
      TURN_CREDENTIAL: 'pw',
    },
    fetchFn,
    { useCache: false }
  );
  assert.deepEqual(r.sources, ['metered', 'manual'], 'Cloudflare 500 is skipped, others still used');
  assert.equal(r.relay, true);
  assert.ok(r.iceServers.some((s) => s.username === 'me' && Array.isArray(s.urls) && s.urls.length === 2));
});
