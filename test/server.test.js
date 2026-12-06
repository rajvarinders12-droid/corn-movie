import test from 'node:test';
import assert from 'node:assert/strict';
import { io as createClient } from 'socket.io-client';
import { createWatchPartyServer, normalizeName, normalizeRoomId } from '../server.js';
import { REACTION_EMOJIS } from '../public/transport.js';

function startTestServer() {
  return new Promise((resolve) => {
    const instance = createWatchPartyServer();
    instance.server.listen(0, '127.0.0.1', () => {
      const addr = instance.server.address();
      resolve({
        ...instance,
        url: `http://127.0.0.1:${addr.port}`,
      });
    });
  });
}

function connectClient(url) {
  return new Promise((resolve, reject) => {
    const client = createClient(url, {
      transports: ['websocket'],
      forceNew: true,
    });
    client.once('connect', () => resolve(client));
    client.once('connect_error', reject);
  });
}

function joinRoom(client, payload) {
  return new Promise((resolve) => {
    client.emit('join-room', payload, resolve);
  });
}

function waitForEvent(client, eventName) {
  return new Promise((resolve) => {
    client.once(eventName, resolve);
  });
}

test('normalizeRoomId and normalizeName sanitize inputs', () => {
  assert.equal(normalizeRoomId(' gang-42! '), 'GANG-42');
  assert.equal(normalizeRoomId(''), '');
  assert.equal(normalizeName('   Alex   Smith  '), 'Alex Smith');
  assert.equal(normalizeName('   '), 'Guest');
});

test('HTTP endpoints serve UI, health, and ICE config', async () => {
  const srv = await startTestServer();
  try {
    const [htmlRes, healthRes, iceRes] = await Promise.all([
      fetch(`${srv.url}/`),
      fetch(`${srv.url}/health`),
      fetch(`${srv.url}/api/ice-config`),
    ]);

    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.match(html, /Movie Gang/);

    const health = await healthRes.json();
    assert.equal(health.ok, true);

    const ice = await iceRes.json();
    assert.ok(Array.isArray(ice.iceServers));
    assert.ok(ice.iceServers.length >= 1);
  } finally {
    await new Promise((r) => srv.server.close(r));
  }
});

test('Watch party supports host, chat, mic state, WebRTC signaling, and host handoff', async () => {
  const srv = await startTestServer();
  const host = await connectClient(srv.url);
  const friend = await connectClient(srv.url);

  try {
    const hostJoin = await joinRoom(host, {
      roomId: 'movie1',
      name: 'HostUser',
      micEnabled: true,
    });
    assert.equal(hostJoin.ok, true);
    assert.equal(hostJoin.roomId, 'MOVIE1');
    assert.equal(hostJoin.hostId, host.id);

    const joinedNotice = waitForEvent(host, 'participant-joined');
    const friendJoin = await joinRoom(friend, {
      roomId: 'MOVIE1',
      name: 'FriendUser',
      micEnabled: false,
    });
    assert.equal(friendJoin.ok, true);
    assert.equal(friendJoin.hostId, host.id);
    assert.equal(friendJoin.participants.length, 2);

    const joinedPayload = await joinedNotice;
    assert.equal(joinedPayload.participant.name, 'FriendUser');

    // Chat broadcast
    const chatPromise = waitForEvent(friend, 'chat-message');
    host.emit('chat-message', { text: 'Can you hear the movie?' });
    const msg = await chatPromise;
    assert.equal(msg.senderName, 'HostUser');
    assert.equal(msg.text, 'Can you hear the movie?');

    // Mic toggle broadcast
    const micPromise = waitForEvent(host, 'participant-mic-updated');
    friend.emit('mic-state', { micEnabled: true });
    const micUpdate = await micPromise;
    assert.equal(micUpdate.participantId, friend.id);
    assert.equal(micUpdate.micEnabled, true);

    // WebRTC signaling forwarding (stream channel)
    const signalPromise = waitForEvent(friend, 'webrtc-signal');
    host.emit('webrtc-signal', {
      targetId: friend.id,
      channel: 'stream',
      data: { description: { type: 'offer', sdp: 'v=0' } },
    });
    const signal = await signalPromise;
    assert.equal(signal.fromId, host.id);
    assert.equal(signal.channel, 'stream');
    assert.equal(signal.data.description.type, 'offer');

    // Non-host cannot emit stream-status
    let viewerHijackTriggered = false;
    host.once('stream-status-updated', () => {
      viewerHijackTriggered = true;
    });
    friend.emit('stream-status', { active: true });
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(viewerHijackTriggered, false);

    // Host leaving promotes friend to host
    const leftPromise = waitForEvent(friend, 'participant-left');
    host.disconnect();
    const leftPayload = await leftPromise;
    assert.equal(leftPayload.hostChanged, true);
    assert.equal(leftPayload.hostId, friend.id);
  } finally {
    host.disconnect();
    friend.disconnect();
    await new Promise((r) => srv.server.close(r));
  }
});

test('Reactions are broadcast to the whole room; unknown emoji are dropped', async () => {
  const srv = await startTestServer();
  const a = await connectClient(srv.url);
  const b = await connectClient(srv.url);

  try {
    await joinRoom(a, { roomId: 'react1', name: 'Alice', micEnabled: false });
    await joinRoom(b, { roomId: 'react1', name: 'Bob', micEnabled: false });

    const bSees = waitForEvent(b, 'reaction');
    const aSees = waitForEvent(a, 'reaction');
    a.emit('reaction', { emoji: REACTION_EMOJIS[0] });
    const got = await bSees;
    assert.equal(got.emoji, REACTION_EMOJIS[0]);
    assert.equal(got.senderName, 'Alice');
    assert.equal(got.senderId, a.id);
    await aSees; // sender also gets it so the UI has one code path

    let leaked = false;
    b.once('reaction', () => { leaked = true; });
    await new Promise((r) => setTimeout(r, 200));
    a.emit('reaction', { emoji: 'not-an-allowed-emoji' });
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(leaked, false);
  } finally {
    a.disconnect();
    b.disconnect();
    await new Promise((r) => srv.server.close(r));
  }
});
