import test from 'node:test';
import assert from 'node:assert/strict';
import { createPeerJSTransport } from '../public/transport.js';

function createFakePeerClass() {
  const registry = new Map();
  let counter = 0;

  class FakeConnection {
    constructor(peerId) {
      this.peer = peerId;
      this.open = false;
      this.remote = null;
      this.handlers = new Map();
    }
    on(event, fn) {
      if (!this.handlers.has(event)) this.handlers.set(event, []);
      this.handlers.get(event).push(fn);
    }
    emitLocal(event, ...args) {
      for (const fn of this.handlers.get(event) || []) fn(...args);
    }
    send(data) {
      if (!this.open || !this.remote) return;
      queueMicrotask(() => {
        this.remote.emitLocal('data', structuredClone(data));
      });
    }
    close() {
      if (!this.open) return;
      this.open = false;
      this.emitLocal('close');
      if (this.remote && this.remote.open) {
        this.remote.open = false;
        this.remote.emitLocal('close');
      }
    }
  }

  return class FakePeer {
    constructor(id) {
      this.handlers = new Map();
      this.destroyed = false;
      this.connections = [];
      const assignedId = id || `anon-${++counter}`;

      queueMicrotask(() => {
        if (this.destroyed) return;
        if (registry.has(assignedId)) {
          this.emitLocal('error', { type: 'unavailable-id', message: 'ID is taken' });
          return;
        }
        this.id = assignedId;
        registry.set(assignedId, this);
        this.emitLocal('open', assignedId);
      });
    }
    on(event, fn) {
      if (!this.handlers.has(event)) this.handlers.set(event, []);
      this.handlers.get(event).push(fn);
    }
    emitLocal(event, ...args) {
      for (const fn of this.handlers.get(event) || []) fn(...args);
    }
    connect(targetId) {
      const targetPeer = registry.get(targetId);
      const clientConn = new FakeConnection(targetId);
      if (!targetPeer) {
        queueMicrotask(() => {
          this.emitLocal('error', { type: 'peer-unavailable', message: 'Peer not found' });
        });
        return clientConn;
      }

      const hostConn = new FakeConnection(this.id);
      clientConn.remote = hostConn;
      hostConn.remote = clientConn;
      this.connections.push(clientConn);
      targetPeer.connections.push(hostConn);

      queueMicrotask(() => {
        clientConn.open = true;
        hostConn.open = true;
        targetPeer.emitLocal('connection', hostConn);
        clientConn.emitLocal('open');
      });
      return clientConn;
    }
    destroy() {
      this.destroyed = true;
      if (this.id && registry.get(this.id) === this) {
        registry.delete(this.id);
      }
      for (const conn of this.connections) {
        conn.close();
      }
    }
  };
}

function joinViaTransport(transport, payload) {
  return new Promise((resolve) => {
    transport.emit('join-room', payload, resolve);
  });
}

test('PeerJS static transport handles host creation, viewer join, chat, mic, WebRTC relay, and room close', async () => {
  const FakePeer = createFakePeerClass();
  const host = createPeerJSTransport({ PeerCtor: FakePeer });
  const friend = createPeerJSTransport({ PeerCtor: FakePeer });

  try {
    const hostAck = await joinViaTransport(host, {
      roomId: 'party7',
      name: 'HostA',
      micEnabled: true,
    });
    assert.equal(hostAck.ok, true);
    assert.equal(hostAck.roomId, 'PARTY7');
    assert.equal(hostAck.selfId, 'mg-party-PARTY7');
    assert.equal(hostAck.hostId, 'mg-party-PARTY7');

    let hostSawJoin = null;
    host.on('participant-joined', (payload) => {
      hostSawJoin = payload;
    });

    const friendAck = await joinViaTransport(friend, {
      roomId: 'PARTY7',
      name: 'FriendB',
      micEnabled: false,
    });
    assert.equal(friendAck.ok, true);
    assert.equal(friendAck.hostId, 'mg-party-PARTY7');
    assert.equal(friendAck.participants.length, 2);
    assert.equal(hostSawJoin.participant.name, 'FriendB');

    // Chat from friend -> host receives
    const hostChatPromise = new Promise((resolve) => host.on('chat-message', resolve));
    friend.emit('chat-message', { text: 'Hello from static Vercel!' });
    const chatMsg = await hostChatPromise;
    assert.equal(chatMsg.senderName, 'FriendB');
    assert.equal(chatMsg.text, 'Hello from static Vercel!');

    // WebRTC stream signal from host -> friend receives
    const friendSignalPromise = new Promise((resolve) => friend.on('webrtc-signal', resolve));
    host.emit('webrtc-signal', {
      targetId: friendAck.selfId,
      channel: 'stream',
      data: { description: { type: 'offer', sdp: 'v=0' } },
    });
    const sig = await friendSignalPromise;
    assert.equal(sig.fromId, hostAck.selfId);
    assert.equal(sig.channel, 'stream');

    // Mic state from friend -> host receives
    const micPromise = new Promise((resolve) => host.on('participant-mic-updated', resolve));
    friend.emit('mic-state', { micEnabled: true });
    const micUpdate = await micPromise;
    assert.equal(micUpdate.participantId, friendAck.selfId);
    assert.equal(micUpdate.micEnabled, true);

    // Host leaves -> friend receives room-closed
    const roomClosedPromise = new Promise((resolve) => friend.on('room-closed', resolve));
    host.disconnect();
    const closed = await roomClosedPromise;
    assert.match(closed.message, /host left/i);
  } finally {
    host.disconnect();
    friend.disconnect();
  }
});
