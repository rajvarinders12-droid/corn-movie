const MAX_CHAT_HISTORY = 50;
const MAX_CHAT_LENGTH = 500;
const MAX_NAME_LENGTH = 24;

export function normalizeRoomId(raw) {
  if (typeof raw !== 'string') return '';
  return raw
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, '')
    .slice(0, 16);
}

export function normalizeName(raw) {
  if (typeof raw !== 'string') return 'Guest';
  const cleaned = raw.trim().replace(/\s+/g, ' ').slice(0, MAX_NAME_LENGTH);
  return cleaned || 'Guest';
}

function createEmitter() {
  const listeners = new Map();
  return {
    on(event, fn) {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event).add(fn);
    },
    off(event, fn) {
      listeners.get(event)?.delete(fn);
    },
    trigger(event, ...args) {
      const set = listeners.get(event);
      if (!set) return;
      for (const fn of set) fn(...args);
    },
  };
}

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = src;
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error(`Failed to load ${src}`));
    document.head.appendChild(script);
  });
}

async function tryLoadSocketIO() {
  if (typeof window.io === 'function') return window.io;
  try {
    const res = await fetch('./health', { cache: 'no-store' });
    if (!res.ok) return null;
    await loadScript('./socket.io/socket.io.js');
    return typeof window.io === 'function' ? window.io : null;
  } catch {
    return null;
  }
}

async function ensurePeerJS() {
  if (typeof window.Peer === 'function') return window.Peer;
  const cdns = [
    'https://unpkg.com/peerjs@1.5.4/dist/peerjs.min.js',
    'https://cdn.jsdelivr.net/npm/peerjs@1.5.4/dist/peerjs.min.js',
  ];
  for (const url of cdns) {
    try {
      await loadScript(url);
      if (typeof window.Peer === 'function') return window.Peer;
    } catch {
      // Try next CDN
    }
  }
  throw new Error('Could not load PeerJS library. Check your internet connection.');
}

/**
 * Socket.IO transport (used when running server.js via Node / Render / tunnel).
 */
export function createSocketIOTransport(ioFactory) {
  const socket = ioFactory();
  return {
    mode: 'socketio',
    on(event, handler) {
      socket.on(event, handler);
    },
    emit(event, payload, ack) {
      if (typeof ack === 'function') {
        socket.emit(event, payload, ack);
      } else {
        socket.emit(event, payload);
      }
    },
    disconnect() {
      socket.disconnect();
    },
  };
}

/**
 * PeerJS serverless hub transport (works 100% statically on GitHub Pages / Vercel).
 * The first person in a room claims `mg-party-<ROOM>` and relays chat + WebRTC signals.
 */
export function createPeerJSTransport({ PeerCtor } = {}) {
  const emitter = createEmitter();
  let peer = null;
  let isRoomHost = false;
  let hostConn = null;
  let destroyed = false;

  const roomState = {
    id: '',
    hostId: '',
    streamActive: false,
    mediaState: {
      title: '',
      currentTime: 0,
      duration: 0,
      paused: true,
      sourceMode: 'none',
    },
    participants: new Map(),
    connections: new Map(),
    chatHistory: [],
  };

  function serializeParticipants() {
    return Array.from(roomState.participants.values()).map((p) => ({
      ...p,
      isHost: p.id === roomState.hostId,
    }));
  }

  function pushSystemMessage(text) {
    const entry = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      senderId: 'system',
      senderName: 'System',
      text,
      timestamp: Date.now(),
      system: true,
    };
    roomState.chatHistory.push(entry);
    if (roomState.chatHistory.length > MAX_CHAT_HISTORY) {
      roomState.chatHistory.shift();
    }
    return entry;
  }

  function broadcastToViewers(msg, exceptPeerId = null) {
    for (const [peerId, conn] of roomState.connections.entries()) {
      if (peerId === exceptPeerId) continue;
      if (conn.open) {
        conn.send(msg);
      }
    }
  }

  function handleHostIncomingMessage(senderId, conn, msg) {
    if (!msg || typeof msg !== 'object') return;

    if (msg.type === 'join-room') {
      const name = normalizeName(msg.name);
      const micEnabled = Boolean(msg.micEnabled);
      const participant = {
        id: senderId,
        name,
        micEnabled,
        speaking: false,
      };
      roomState.participants.set(senderId, participant);
      roomState.connections.set(senderId, conn);

      const joinMsg = pushSystemMessage(`${name} joined the party.`);
      const serializedParticipant = { ...participant, isHost: false };

      conn.send({
        type: 'join-ack',
        ok: true,
        roomId: roomState.id,
        selfId: senderId,
        hostId: roomState.hostId,
        streamActive: roomState.streamActive,
        mediaState: roomState.mediaState,
        participants: serializeParticipants(),
        chatHistory: roomState.chatHistory,
      });

      // Notify Host UI and other Viewers
      emitter.trigger('participant-joined', {
        participant: serializedParticipant,
        systemMessage: joinMsg,
      });
      broadcastToViewers(
        {
          type: 'participant-joined',
          participant: serializedParticipant,
          systemMessage: joinMsg,
        },
        senderId
      );
      return;
    }

    if (msg.type === 'webrtc-signal') {
      const { targetId, channel, data } = msg;
      if (!targetId || !data) return;
      if (channel !== 'voice' && channel !== 'stream') return;

      if (targetId === roomState.hostId) {
        emitter.trigger('webrtc-signal', { fromId: senderId, channel, data });
      } else {
        const targetConn = roomState.connections.get(targetId);
        if (targetConn?.open) {
          targetConn.send({ type: 'webrtc-signal', fromId: senderId, channel, data });
        }
      }
      return;
    }

    if (msg.type === 'mic-state') {
      const p = roomState.participants.get(senderId);
      if (!p) return;
      p.micEnabled = Boolean(msg.micEnabled);
      if (!p.micEnabled) p.speaking = false;

      const payload = { participantId: senderId, micEnabled: p.micEnabled };
      emitter.trigger('participant-mic-updated', payload);
      broadcastToViewers({ type: 'participant-mic-updated', ...payload }, senderId);
      return;
    }

    if (msg.type === 'speaking-state') {
      const p = roomState.participants.get(senderId);
      if (!p) return;
      const nextSpeaking = Boolean(msg.speaking) && p.micEnabled;
      if (p.speaking === nextSpeaking) return;
      p.speaking = nextSpeaking;

      const payload = { participantId: senderId, speaking: nextSpeaking };
      emitter.trigger('participant-speaking', payload);
      broadcastToViewers({ type: 'participant-speaking', ...payload }, senderId);
      return;
    }

    if (msg.type === 'chat-message') {
      const p = roomState.participants.get(senderId);
      if (!p) return;
      const cleaned = typeof msg.text === 'string' ? msg.text.trim().slice(0, MAX_CHAT_LENGTH) : '';
      if (!cleaned) return;

      const message = {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        senderId,
        senderName: p.name,
        text: cleaned,
        timestamp: Date.now(),
        system: false,
      };
      roomState.chatHistory.push(message);
      if (roomState.chatHistory.length > MAX_CHAT_HISTORY) {
        roomState.chatHistory.shift();
      }

      emitter.trigger('chat-message', message);
      broadcastToViewers({ type: 'chat-message', message });
    }
  }

  function setupHostPeer(hostPeer, roomId, hostName, micEnabled, ack) {
    isRoomHost = true;
    peer = hostPeer;
    roomState.id = roomId;
    roomState.hostId = hostPeer.id;
    roomState.streamActive = false;
    roomState.participants.clear();
    roomState.connections.clear();
    roomState.chatHistory = [];

    const hostParticipant = {
      id: hostPeer.id,
      name: normalizeName(hostName),
      micEnabled: Boolean(micEnabled),
      speaking: false,
    };
    roomState.participants.set(hostPeer.id, hostParticipant);
    const joinMsg = pushSystemMessage(`${hostParticipant.name} created the party.`);

    hostPeer.on('connection', (conn) => {
      conn.on('data', (msg) => handleHostIncomingMessage(conn.peer, conn, msg));
      conn.on('close', () => {
        const leaving = roomState.participants.get(conn.peer);
        roomState.connections.delete(conn.peer);
        roomState.participants.delete(conn.peer);
        if (!leaving) return;

        const leaveMsg = pushSystemMessage(`${leaving.name} left the party.`);
        const payload = {
          participantId: conn.peer,
          hostId: roomState.hostId,
          hostChanged: false,
          participants: serializeParticipants(),
          systemMessage: leaveMsg,
        };
        emitter.trigger('participant-left', payload);
        broadcastToViewers({ type: 'participant-left', ...payload });
      });
    });

    if (typeof ack === 'function') {
      ack({
        ok: true,
        roomId,
        selfId: hostPeer.id,
        hostId: hostPeer.id,
        streamActive: false,
        mediaState: roomState.mediaState,
        participants: serializeParticipants(),
        chatHistory: [joinMsg],
      });
    }
  }

  function handleViewerMessage(msg) {
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'participant-joined') {
      emitter.trigger('participant-joined', {
        participant: msg.participant,
        systemMessage: msg.systemMessage,
      });
    } else if (msg.type === 'participant-left') {
      emitter.trigger('participant-left', msg);
    } else if (msg.type === 'participant-mic-updated') {
      emitter.trigger('participant-mic-updated', {
        participantId: msg.participantId,
        micEnabled: msg.micEnabled,
      });
    } else if (msg.type === 'participant-speaking') {
      emitter.trigger('participant-speaking', {
        participantId: msg.participantId,
        speaking: msg.speaking,
      });
    } else if (msg.type === 'webrtc-signal') {
      emitter.trigger('webrtc-signal', {
        fromId: msg.fromId,
        channel: msg.channel,
        data: msg.data,
      });
    } else if (msg.type === 'stream-status-updated') {
      emitter.trigger('stream-status-updated', {
        active: msg.active,
        mediaState: msg.mediaState,
      });
    } else if (msg.type === 'playback-sync-updated') {
      emitter.trigger('playback-sync-updated', msg.mediaState);
    } else if (msg.type === 'chat-message') {
      emitter.trigger('chat-message', msg.message);
    }
  }

  async function joinRoom({ roomId, name, micEnabled }, ack, allowRetry = true) {
    const PeerClass = PeerCtor || (await ensurePeerJS());
    const cleanRoom = normalizeRoomId(roomId);
    if (!cleanRoom) {
      ack?.({ ok: false, error: 'Please enter a valid room code.' });
      return;
    }

    const hostPeerId = `mg-party-${cleanRoom}`;
    const candidatePeer = new PeerClass(hostPeerId, { debug: 1 });
    let settled = false;

    candidatePeer.on('open', () => {
      if (settled || destroyed) return;
      settled = true;
      setupHostPeer(candidatePeer, cleanRoom, name, micEnabled, ack);
    });

    candidatePeer.on('error', (err) => {
      if (settled || destroyed) return;
      if (err.type === 'unavailable-id') {
        settled = true;
        candidatePeer.destroy();
        connectAsViewer(PeerClass, hostPeerId, cleanRoom, name, micEnabled, ack, allowRetry);
      } else {
        settled = true;
        candidatePeer.destroy();
        ack?.({ ok: false, error: err.message || 'Could not connect to PeerJS signaling.' });
      }
    });
  }

  function connectAsViewer(PeerClass, hostPeerId, cleanRoom, name, micEnabled, ack, allowRetry) {
    isRoomHost = false;
    const viewerPeer = new PeerClass(undefined, { debug: 1 });
    peer = viewerPeer;
    let acked = false;

    const timeout = setTimeout(() => {
      if (!acked) {
        acked = true;
        viewerPeer.destroy();
        ack?.({ ok: false, error: 'Timed out connecting to room host. Make sure the host is still in the room.' });
      }
    }, 10000);

    viewerPeer.on('open', () => {
      const conn = viewerPeer.connect(hostPeerId, { reliable: true });
      hostConn = conn;

      conn.on('open', () => {
        conn.send({ type: 'join-room', roomId: cleanRoom, name, micEnabled });
      });

      conn.on('data', (msg) => {
        if (msg?.type === 'join-ack' && !acked) {
          acked = true;
          clearTimeout(timeout);
          ack?.(msg);
          return;
        }
        handleViewerMessage(msg);
      });

      conn.on('close', () => {
        if (!destroyed && acked) {
          emitter.trigger('room-closed', {
            message: 'The host left the room. Create or join a new room to continue.',
          });
        }
      });
    });

    viewerPeer.on('error', (err) => {
      if (acked || destroyed) return;
      clearTimeout(timeout);
      acked = true;
      viewerPeer.destroy();

      if (err.type === 'peer-unavailable' && allowRetry) {
        // Host peer just expired; retry claiming host once
        joinRoom({ roomId: cleanRoom, name, micEnabled }, ack, false);
        return;
      }
      ack?.({ ok: false, error: err.message || 'Failed to join room.' });
    });
  }

  function unloadCleanup() {
    if (peer && !peer.destroyed) {
      peer.destroy();
    }
  }
  if (typeof window !== 'undefined') {
    window.addEventListener('beforeunload', unloadCleanup);
  }

  // Trigger connect immediately once listener attaches
  setTimeout(() => {
    if (!destroyed) emitter.trigger('connect');
  }, 0);

  return {
    mode: 'peerjs',
    on(event, handler) {
      emitter.on(event, handler);
    },
    emit(event, payload = {}, ack) {
      if (event === 'join-room') {
        joinRoom(payload, ack);
        return;
      }

      if (isRoomHost) {
        if (event === 'webrtc-signal') {
          const { targetId, channel, data } = payload;
          const targetConn = roomState.connections.get(targetId);
          if (targetConn?.open) {
            targetConn.send({
              type: 'webrtc-signal',
              fromId: roomState.hostId,
              channel,
              data,
            });
          }
        } else if (event === 'mic-state') {
          const p = roomState.participants.get(roomState.hostId);
          if (p) {
            p.micEnabled = Boolean(payload.micEnabled);
            if (!p.micEnabled) p.speaking = false;
            broadcastToViewers({
              type: 'participant-mic-updated',
              participantId: roomState.hostId,
              micEnabled: p.micEnabled,
            });
          }
        } else if (event === 'speaking-state') {
          const p = roomState.participants.get(roomState.hostId);
          if (p) {
            const next = Boolean(payload.speaking) && p.micEnabled;
            if (p.speaking !== next) {
              p.speaking = next;
              broadcastToViewers({
                type: 'participant-speaking',
                participantId: roomState.hostId,
                speaking: next,
              });
            }
          }
        } else if (event === 'stream-status') {
          roomState.streamActive = Boolean(payload.active);
          if (payload.mediaState) {
            roomState.mediaState = { ...roomState.mediaState, ...payload.mediaState };
          } else if (!roomState.streamActive) {
            roomState.mediaState = { title: '', currentTime: 0, duration: 0, paused: true, sourceMode: 'none' };
          }
          broadcastToViewers({
            type: 'stream-status-updated',
            active: roomState.streamActive,
            mediaState: roomState.mediaState,
          });
        } else if (event === 'playback-sync') {
          roomState.mediaState = { ...roomState.mediaState, ...payload };
          broadcastToViewers({
            type: 'playback-sync-updated',
            mediaState: roomState.mediaState,
          });
        } else if (event === 'chat-message') {
          const host = roomState.participants.get(roomState.hostId);
          const cleaned = typeof payload.text === 'string' ? payload.text.trim().slice(0, MAX_CHAT_LENGTH) : '';
          if (!host || !cleaned) {
            ack?.({ ok: false });
            return;
          }
          const message = {
            id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            senderId: roomState.hostId,
            senderName: host.name,
            text: cleaned,
            timestamp: Date.now(),
            system: false,
          };
          roomState.chatHistory.push(message);
          if (roomState.chatHistory.length > MAX_CHAT_HISTORY) {
            roomState.chatHistory.shift();
          }
          emitter.trigger('chat-message', message);
          broadcastToViewers({ type: 'chat-message', message });
          ack?.({ ok: true, message });
        }
        return;
      }

      // Viewer sends to Host via DataConnection
      if (hostConn?.open) {
        hostConn.send({ type: event, ...payload });
      }
    },
    disconnect() {
      destroyed = true;
      if (typeof window !== 'undefined') {
        window.removeEventListener('beforeunload', unloadCleanup);
      }
      if (hostConn) {
        try { hostConn.close(); } catch {}
        hostConn = null;
      }
      if (peer && !peer.destroyed) {
        peer.destroy();
      }
      peer = null;
    },
  };
}

export async function createAutoTransport() {
  const ioFactory = await tryLoadSocketIO();
  if (ioFactory) {
    return createSocketIOTransport(ioFactory);
  }
  return createPeerJSTransport();
}
