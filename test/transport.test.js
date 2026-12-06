import test from 'node:test';
import assert from 'node:assert/strict';
import { createMqttTransport, pickHostId } from '../public/transport.js';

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
