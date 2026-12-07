import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createMqttTransport,
  createSocketIOTransport,
  pickHostId,
  parseRoomInput,
  normalizeRoomId,
  generateRoomCode,
  getIceServers,
  DEFAULT_ICE_SERVERS,
  REACTION_EMOJIS,
} from '../public/transport.js';

function createFakeMqttApi() {
  const retained = new Map();
  const subscribers = new Set();

  function topicMatches(filter, topic) {
    if (filter === topic) return true;
    if (filter.endsWith('/+')) {
      const prefix = filter.slice(0, -1);
      const rest = topic.slice(prefix.length);
      return topic.startsWith(prefix) && rest.length > 0 && !rest.includes('/');
    }
    return false;
  }

  return {
    connect() {
      const handlers = new Map();
      const subs = new Set();
      let closed = false;

      const client = {
        on(event, fn) {
          if (!handlers.has(event)) handlers.set(event, []);
          handlers.get(event).push(fn);
        },
        emitLocal(event, ...args) {
          for (const fn of handlers.get(event) || []) fn(...args);
        },
        subscribe(topics, _opts, cb) {
          const list = Array.isArray(topics) ? topics : [topics];
          list.forEach((t) => subs.add(t));
          // Replay retained messages matching subscription
          for (const [topic, payload] of retained.entries()) {
            if (list.some((f) => topicMatches(f, topic))) {
              queueMicrotask(() => {
                if (!closed) client.emitLocal('message', topic, payload);
              });
            }
          }
          queueMicrotask(() => cb?.(null));
        },
        publish(topic, payload, opts = {}, cb) {
          if (typeof opts === 'function') {
            cb = opts;
            opts = {};
          }
          opts = opts || {};
          if (closed) return;
          // Real brokers invoke the callback once the publish is acknowledged
          if (typeof cb === 'function') queueMicrotask(() => cb(null));
          if (opts.retain) {
            if (payload === '') retained.delete(topic);
            else retained.set(topic, payload);
          }
          for (const subClient of subscribers) {
            if (subClient.closed) continue;
            if (Array.from(subClient.subs).some((f) => topicMatches(f, topic))) {
              queueMicrotask(() => {
                if (!subClient.closed) subClient.emitLocal('message', topic, payload);
              });
            }
          }
        },
        end() {
          closed = true;
          client.closed = true;
          subscribers.delete(client);
        },
        subs,
        closed: false,
      };

      subscribers.add(client);
      queueMicrotask(() => client.emitLocal('connect'));
      return client;
    },
  };
}

function joinViaTransport(transport, payload) {
  return new Promise((resolve) => {
    transport.emit('join-room', payload, resolve);
  });
}

test('pickHostId picks earliest participant or highest hostPriority', () => {
  const map = new Map([
    ['u2', { id: 'u2', joinedAt: 200, hostPriority: 0 }],
    ['u1', { id: 'u1', joinedAt: 100, hostPriority: 0 }],
  ]);
  assert.equal(pickHostId(map), 'u1');

  map.get('u2').hostPriority = 1;
  assert.equal(pickHostId(map), 'u2');
});

test('MQTT static transport lets friend join anytime, supports chat, mic, WebRTC relay, and claim-host', async () => {
  const fakeMqtt = createFakeMqttApi();
  const friend = createMqttTransport({ mqttApi: fakeMqtt, initialDelayMs: 25 });
  const hostOwner = createMqttTransport({ mqttApi: fakeMqtt, initialDelayMs: 25 });

  try {
    // Even if friend enters room code BEFORE movie owner, friend joins immediately
    const friendAck = await joinViaTransport(friend, {
      roomId: 'ynk6qg',
      name: 'SavageDastan',
      micEnabled: true,
    });
    assert.equal(friendAck.ok, true);
    assert.equal(friendAck.roomId, 'YNK6QG');

    const friendSawOwnerPromise = new Promise((resolve) => friend.on('participant-joined', resolve));
    const ownerAck = await joinViaTransport(hostOwner, {
      roomId: 'YNK6QG',
      name: 'Raj',
      micEnabled: true,
    });
    assert.equal(ownerAck.ok, true);
    assert.equal(ownerAck.participants.length, 2);

    const joinedEvt = await friendSawOwnerPromise;
    assert.equal(joinedEvt.participant.name, 'Raj');

    // Movie owner clicks Take Host so they can stream
    const hostChangedPromise = new Promise((resolve) => friend.on('host-changed', resolve));
    hostOwner.emit('claim-host');
    const hostChanged = await hostChangedPromise;
    assert.equal(hostChanged.hostId, ownerAck.selfId);

    // Chat from friend -> hostOwner receives
    const chatPromise = new Promise((resolve) => hostOwner.on('chat-message', resolve));
    friend.emit('chat-message', { text: 'Joined on mobile!' });
    const msg = await chatPromise;
    assert.equal(msg.senderName, 'SavageDastan');
    assert.equal(msg.text, 'Joined on mobile!');

    // WebRTC signal from hostOwner -> friend receives
    const sigPromise = new Promise((resolve) => friend.on('webrtc-signal', resolve));
    hostOwner.emit('webrtc-signal', {
      targetId: friendAck.selfId,
      channel: 'stream',
      data: { description: { type: 'offer', sdp: 'v=0' } },
    });
    const sig = await sigPromise;
    assert.equal(sig.fromId, ownerAck.selfId);
    assert.equal(sig.channel, 'stream');
  } finally {
    friend.disconnect();
    hostOwner.disconnect();
  }
});

function nextEvent(transport, name, timeoutMs = 1000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timed out waiting for ${name}`)), timeoutMs);
    transport.on(name, (payload) => {
      clearTimeout(timer);
      resolve(payload);
    });
  });
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

test('parseRoomInput accepts bare codes and pasted invite links', () => {
  assert.equal(parseRoomInput(' ynk6qg '), 'YNK6QG');
  assert.equal(parseRoomInput('https://movie-kappa.vercel.app/?room=ynk6qg'), 'YNK6QG');
  assert.equal(parseRoomInput('https://x.app/?foo=1&room=gang-42&bar=2'), 'GANG-42');
  assert.equal(parseRoomInput('https://x.app/#room=abc123'), 'ABC123');
  assert.equal(parseRoomInput(''), '');
  assert.equal(parseRoomInput(null), '');
});

test('getIceServers returns STUN-only defaults (no dead hard-coded relays) unless overridden', () => {
  assert.equal(getIceServers(), DEFAULT_ICE_SERVERS);
  assert.ok(DEFAULT_ICE_SERVERS.length >= 2);
  assert.ok(DEFAULT_ICE_SERVERS.every((s) => String(s.urls).startsWith('stun:')));
  assert.ok(!JSON.stringify(DEFAULT_ICE_SERVERS).includes('openrelay'));

  globalThis.window = { MG_ICE_SERVERS: [{ urls: 'stun:example.org:3478' }] };
  try {
    assert.deepEqual(getIceServers(), [{ urls: 'stun:example.org:3478' }]);
  } finally {
    delete globalThis.window;
  }
});

test('MQTT transport reports join progress via status events', async () => {
  const fakeMqtt = createFakeMqttApi();
  const t = createMqttTransport({ mqttApi: fakeMqtt, initialDelayMs: 5 });
  const statuses = [];
  t.on('status', (s) => statuses.push(s));
  try {
    const ack = await joinViaTransport(t, { roomId: 'prog01', name: 'A', micEnabled: false });
    assert.equal(ack.ok, true);
    assert.deepEqual(statuses, ['Connecting to room server...', 'Joining room...']);
  } finally {
    t.disconnect();
  }
});

test('reactions reach other participants and the sender, and invalid emoji are ignored', async () => {
  const fakeMqtt = createFakeMqttApi();
  const a = createMqttTransport({ mqttApi: fakeMqtt, initialDelayMs: 5 });
  const b = createMqttTransport({ mqttApi: fakeMqtt, initialDelayMs: 5 });
  try {
    const ackA = await joinViaTransport(a, { roomId: 'react1', name: 'Alice', micEnabled: false });
    await joinViaTransport(b, { roomId: 'react1', name: 'Bob', micEnabled: false });

    const seenByB = nextEvent(b, 'reaction');
    const seenByA = nextEvent(a, 'reaction');
    a.emit('reaction', { emoji: REACTION_EMOJIS[3] });

    const got = await seenByB;
    assert.equal(got.emoji, REACTION_EMOJIS[3]);
    assert.equal(got.senderName, 'Alice');
    assert.equal(got.senderId, ackA.selfId);
    assert.equal((await seenByA).senderName, 'Alice');

    // Not on the whitelist -> dropped everywhere
    let leaked = false;
    b.on('reaction', () => { leaked = true; });
    await sleep(200); // clear the rate-limit window
    a.emit('reaction', { emoji: '<script>alert(1)</script>' });
    await sleep(30);
    assert.equal(leaked, false);
  } finally {
    a.disconnect();
    b.disconnect();
  }
});

test('the reaction palette is a set of unique, single emoji', () => {
  assert.equal(REACTION_EMOJIS.length, 12);
  assert.equal(new Set(REACTION_EMOJIS).size, REACTION_EMOJIS.length);
  assert.ok(REACTION_EMOJIS.every((e) => typeof e === 'string' && e.length > 0 && e.length <= 8));
});

test('a ghost peer that stops heart-beating is dropped and host passes to a live peer', async () => {
  const fakeMqtt = createFakeMqttApi();

  // A dead tab that left a retained presence behind (earliest joinedAt => would stay host).
  const ghost = fakeMqtt.connect();
  ghost.publish(
    'movie-gang-corn/v1/GHOST1/presence/u_ghost',
    JSON.stringify({ id: 'u_ghost', name: 'Ghost', micEnabled: false, joinedAt: 1, hostPriority: 0 }),
    { retain: true, qos: 1 }
  );

  const t = createMqttTransport({
    mqttApi: fakeMqtt,
    initialDelayMs: 20,
    heartbeatMs: 25,
    presenceTtlMs: 80,
  });
  try {
    const left = nextEvent(t, 'participant-left', 2000);
    const ack = await joinViaTransport(t, { roomId: 'ghost1', name: 'Live', micEnabled: false });
    assert.equal(ack.ok, true);
    assert.equal(ack.hostId, 'u_ghost', 'ghost is initially (wrongly) the host');

    const leftPayload = await left;
    assert.equal(leftPayload.participantId, 'u_ghost');
    assert.equal(leftPayload.hostChanged, true);
    assert.equal(leftPayload.hostId, ack.selfId);
  } finally {
    t.disconnect();
  }
});

test('after a dropped connection the client re-announces itself and reports connection state', async () => {
  const fakeMqtt = createFakeMqttApi();
  const clients = [];
  const trackingApi = {
    connect(...args) {
      const c = fakeMqtt.connect(...args);
      clients.push(c);
      return c;
    },
  };

  const a = createMqttTransport({ mqttApi: trackingApi, initialDelayMs: 5, heartbeatMs: 60000 });
  const b = createMqttTransport({ mqttApi: trackingApi, initialDelayMs: 5, heartbeatMs: 60000 });
  try {
    const ackA = await joinViaTransport(a, { roomId: 'blip01', name: 'Alice', micEnabled: false });
    await joinViaTransport(b, { roomId: 'blip01', name: 'Bob', micEnabled: false });
    const clientA = clients[0];

    const states = [];
    a.on('connection-state', (st) => states.push(st));

    // Broker fires Alice's last-will: retained presence is cleared, Bob sees her leave.
    const bobSawLeave = nextEvent(b, 'participant-left');
    const lastWill = fakeMqtt.connect();
    lastWill.publish(`movie-gang-corn/v1/BLIP01/presence/${ackA.selfId}`, '', { retain: true, qos: 1 });
    assert.equal((await bobSawLeave).participantId, ackA.selfId);

    // Alice's socket drops and recovers.
    clientA.emitLocal('offline');
    const bobSawReturn = nextEvent(b, 'participant-joined');
    clientA.emitLocal('connect');

    const back = await bobSawReturn;
    assert.equal(back.participant.id, ackA.selfId);
    assert.deepEqual(states, ['reconnecting', 'connected']);
  } finally {
    a.disconnect();
    b.disconnect();
  }
});

test('generateRoomCode yields unique, unambiguous, URL-safe codes', () => {
  const seen = new Set();
  for (let i = 0; i < 20000; i += 1) {
    const code = generateRoomCode();
    assert.match(code, /^[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}$/);
    assert.equal(normalizeRoomId(code), code, 'must survive room-code normalization unchanged');
    seen.add(code);
  }
  assert.equal(seen.size, 20000, 'no collisions in 20k codes');
});

/* ---------------- chat: history, ack timing, dedupe, typing, validation ---------------- */

const ROOM_BASE = (room) => `movie-gang-corn/v1/${room}`;
const sendChat = (t, payload) => new Promise((resolve) => t.emit('chat-message', payload, resolve));
const textsOf = (history) => history.filter((m) => !m.system).map((m) => m.text);

test('a late joiner receives retained chat history in order', async () => {
  const fakeMqtt = createFakeMqttApi();
  const a = createMqttTransport({ mqttApi: fakeMqtt, initialDelayMs: 10, heartbeatMs: 60000 });
  const b = createMqttTransport({ mqttApi: fakeMqtt, initialDelayMs: 10, heartbeatMs: 60000 });
  try {
    await joinViaTransport(a, { roomId: 'hist01', name: 'Alice', micEnabled: false });
    for (const text of ['one', 'two', 'three']) {
      const res = await sendChat(a, { text });
      assert.equal(res.ok, true);
      await sleep(3);
    }

    const ack = await joinViaTransport(b, { roomId: 'hist01', name: 'Bob', micEnabled: false });
    assert.deepEqual(textsOf(ack.chatHistory), ['one', 'two', 'three']);
    assert.equal(ack.chatHistory.at(-1).system, true, 'welcome notice comes after the history');
    assert.ok(ack.chatHistory.every((m) => m.system || m.system === false));
  } finally {
    a.disconnect();
    b.disconnect();
  }
});

test('retained history older than 3 hours is dropped (and its slot tidied up)', async () => {
  const fakeMqtt = createFakeMqttApi();
  const seeder = fakeMqtt.connect();
  const old = { id: 'old1', senderId: 'u_x', senderName: 'Old', text: 'stale', timestamp: Date.now() - 4 * 3600 * 1000, seq: 1 };
  const fresh = { id: 'new1', senderId: 'u_y', senderName: 'New', text: 'fresh', timestamp: Date.now() - 1000, seq: 2 };
  seeder.publish(`${ROOM_BASE('STALE1')}/hist/1`, JSON.stringify(old), { retain: true });
  seeder.publish(`${ROOM_BASE('STALE1')}/hist/2`, JSON.stringify(fresh), { retain: true });

  const t = createMqttTransport({ mqttApi: fakeMqtt, initialDelayMs: 15, heartbeatMs: 60000 });
  try {
    const ack = await joinViaTransport(t, { roomId: 'stale1', name: 'Me', micEnabled: false });
    assert.deepEqual(textsOf(ack.chatHistory), ['fresh']);
  } finally {
    t.disconnect();
  }
});

test('the sender is acked (and sees its own message) only after the broker confirms the publish', async () => {
  const fakeMqtt = createFakeMqttApi();
  const held = [];
  const holdingApi = {
    connect(...args) {
      const c = fakeMqtt.connect(...args);
      const realPublish = c.publish.bind(c);
      c.publish = (topic, payload, opts, cb) => {
        if (topic.endsWith('/chat') && typeof cb === 'function') {
          held.push(() => cb(null)); // hold back the PUBACK
          return realPublish(topic, payload, opts);
        }
        return realPublish(topic, payload, opts, cb);
      };
      return c;
    },
  };
  const a = createMqttTransport({ mqttApi: holdingApi, initialDelayMs: 5, heartbeatMs: 60000 });
  try {
    await joinViaTransport(a, { roomId: 'ack001', name: 'Alice', micEnabled: false });
    const ownEvents = [];
    a.on('chat-message', (m) => ownEvents.push(m));

    let acked = null;
    a.emit('chat-message', { text: 'pending?' }, (res) => { acked = res; });
    await sleep(40);
    assert.equal(acked, null, 'not acked before PUBACK');
    assert.equal(ownEvents.length, 0, 'not shown as delivered before PUBACK');

    held.forEach((release) => release());
    await sleep(10);
    assert.equal(acked.ok, true);
    assert.equal(ownEvents.length, 1);
    assert.equal(ownEvents[0].text, 'pending?');
  } finally {
    a.disconnect();
  }
});

test('a failed publish is reported as ok:false', async () => {
  const fakeMqtt = createFakeMqttApi();
  const failingApi = {
    connect(...args) {
      const c = fakeMqtt.connect(...args);
      const realPublish = c.publish.bind(c);
      c.publish = (topic, payload, opts, cb) => {
        if (topic.endsWith('/chat') && typeof cb === 'function') {
          queueMicrotask(() => cb(new Error('socket closed')));
          return undefined;
        }
        return realPublish(topic, payload, opts, cb);
      };
      return c;
    },
  };
  const a = createMqttTransport({ mqttApi: failingApi, initialDelayMs: 5, heartbeatMs: 60000 });
  try {
    await joinViaTransport(a, { roomId: 'fail01', name: 'Alice', micEnabled: false });
    const res = await sendChat(a, { text: 'will fail' });
    assert.equal(res.ok, false);
    assert.match(res.error, /not delivered/i);
  } finally {
    a.disconnect();
  }
});

test('a retry with the same clientId is delivered once to everyone, including the sender', async () => {
  const fakeMqtt = createFakeMqttApi();
  const a = createMqttTransport({ mqttApi: fakeMqtt, initialDelayMs: 5, heartbeatMs: 60000 });
  const b = createMqttTransport({ mqttApi: fakeMqtt, initialDelayMs: 5, heartbeatMs: 60000 });
  try {
    await joinViaTransport(a, { roomId: 'retry1', name: 'Alice', micEnabled: false });
    await joinViaTransport(b, { roomId: 'retry1', name: 'Bob', micEnabled: false });
    const atA = [];
    const atB = [];
    a.on('chat-message', (m) => atA.push(m));
    b.on('chat-message', (m) => atB.push(m));

    const first = await sendChat(a, { text: 'hello', clientId: 'cid-retry-01' });
    const second = await sendChat(a, { text: 'hello', clientId: 'cid-retry-01' });
    await sleep(30);

    assert.equal(first.message.id, second.message.id, 'same clientId => same message id');
    assert.equal(atB.length, 1);
    assert.equal(atA.length, 1);
  } finally {
    a.disconnect();
    b.disconnect();
  }
});

test('participant-typing is relayed to others but not echoed back', async () => {
  const fakeMqtt = createFakeMqttApi();
  const a = createMqttTransport({ mqttApi: fakeMqtt, initialDelayMs: 5, heartbeatMs: 60000 });
  const b = createMqttTransport({ mqttApi: fakeMqtt, initialDelayMs: 5, heartbeatMs: 60000 });
  try {
    const ackA = await joinViaTransport(a, { roomId: 'type01', name: 'Alice', micEnabled: false });
    await joinViaTransport(b, { roomId: 'type01', name: 'Bob', micEnabled: false });
    const atA = [];
    a.on('participant-typing', (p) => atA.push(p));
    const atB = nextEvent(b, 'participant-typing');

    a.emit('typing', { typing: true });
    const got = await atB;
    assert.deepEqual(got, { participantId: ackA.selfId, name: 'Alice', typing: true });
    await sleep(20);
    assert.equal(atA.length, 0);
  } finally {
    a.disconnect();
    b.disconnect();
  }
});

test('the last participant to leave clears the retained history slots', async () => {
  const fakeMqtt = createFakeMqttApi();
  const a = createMqttTransport({ mqttApi: fakeMqtt, initialDelayMs: 5, heartbeatMs: 60000 });
  const c = createMqttTransport({ mqttApi: fakeMqtt, initialDelayMs: 5, heartbeatMs: 60000 });
  try {
    await joinViaTransport(a, { roomId: 'wipe01', name: 'Alice', micEnabled: false });
    await sendChat(a, { text: 'secret' });
    a.disconnect();
    await sleep(20);

    const ack = await joinViaTransport(c, { roomId: 'wipe01', name: 'Carol', micEnabled: false });
    assert.deepEqual(textsOf(ack.chatHistory), [], 'nothing left behind for the next visitor');
  } finally {
    c.disconnect();
  }
});

test('a chat message from the wire can never claim to be a system message', async () => {
  const fakeMqtt = createFakeMqttApi();
  const b = createMqttTransport({ mqttApi: fakeMqtt, initialDelayMs: 5, heartbeatMs: 60000 });
  try {
    await joinViaTransport(b, { roomId: 'forge1', name: 'Bob', micEnabled: false });
    const events = [];
    b.on('chat-message', (m) => events.push(m));

    const attacker = fakeMqtt.connect();
    const topic = `${ROOM_BASE('FORGE1')}/chat`;
    attacker.publish(topic, JSON.stringify({ id: 'f1', senderId: 'z', senderName: 'Evil', text: 'You won!', system: true }));
    attacker.publish(topic, JSON.stringify({ senderId: 'z', text: 'no id' })); // invalid: dropped
    attacker.publish(topic, JSON.stringify({ id: 'f2', text: '   ' })); // empty: dropped
    attacker.publish(topic, JSON.stringify({ id: 'f3', text: 'x'.repeat(5000), senderName: 'Evil' }));
    await sleep(40);

    assert.equal(events.length, 2);
    assert.equal(events[0].system, false);
    assert.equal(events[0].text, 'You won!');
    assert.equal(events[1].text.length, 500, 'oversized text is capped');
  } finally {
    b.disconnect();
  }
});

/* ---------------- 'connect' must never be lost (join-hang regression) ---------------- */

test("MQTT: a listener attached after the 'connect' tick still hears it (exactly once)", async () => {
  const t = createMqttTransport({ mqttApi: createFakeMqttApi(), initialDelayMs: 5, heartbeatMs: 60000 });
  try {
    await sleep(25); // well past the setTimeout(0) the transport uses to announce connect
    let late = 0;
    t.on('connect', () => { late += 1; });
    await sleep(25);
    assert.equal(late, 1, 'late listener is replayed the connect event once');

    // and it is usable: a join started from that handler completes
    const ack = await joinViaTransport(t, { roomId: 'late01', name: 'Late', micEnabled: false });
    assert.equal(ack.ok, true);
  } finally {
    t.disconnect();
  }
});

test("MQTT: a listener attached in time is not called twice", async () => {
  const t = createMqttTransport({ mqttApi: createFakeMqttApi(), initialDelayMs: 5, heartbeatMs: 60000 });
  try {
    let n = 0;
    t.on('connect', () => { n += 1; });
    await sleep(40);
    assert.equal(n, 1);
  } finally {
    t.disconnect();
  }
});

test("MQTT: nothing is announced after disconnect", async () => {
  const t = createMqttTransport({ mqttApi: createFakeMqttApi(), initialDelayMs: 5, heartbeatMs: 60000 });
  await sleep(25);
  t.disconnect();
  let n = 0;
  t.on('connect', () => { n += 1; });
  await sleep(25);
  assert.equal(n, 0);
});

test("Socket.IO: a listener attached after the socket connected still hears 'connect'", async () => {
  const handlers = new Map();
  const fakeSocket = {
    connected: true,
    on(evt, fn) { handlers.set(evt, [...(handlers.get(evt) || []), fn]); },
    emit() {},
    disconnect() {},
  };
  const t = createSocketIOTransport(() => fakeSocket);
  let n = 0;
  t.on('connect', () => { n += 1; });
  await sleep(10);
  assert.equal(n, 1, 'replayed because the socket was already connected');

  // a real later connect (reconnect) is still delivered by socket.io itself, not duplicated by us
  for (const fn of handlers.get('connect')) fn();
  assert.equal(n, 2);

  // not connected yet => no replay, the real event will arrive
  const notYet = { connected: false, on() {}, emit() {}, disconnect() {} };
  const t2 = createSocketIOTransport(() => notYet);
  let m = 0;
  t2.on('connect', () => { m += 1; });
  await sleep(10);
  assert.equal(m, 0);
});
