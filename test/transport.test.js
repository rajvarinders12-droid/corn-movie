import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createMqttTransport,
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
        publish(topic, payload, opts = {}) {
          if (closed) return;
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

test('getIceServers returns defaults (with TURN) unless overridden', () => {
  assert.equal(getIceServers(), DEFAULT_ICE_SERVERS);
  assert.ok(DEFAULT_ICE_SERVERS.some((s) => JSON.stringify(s.urls).includes('turn')));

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
