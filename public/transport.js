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

async function ensureMqtt() {
  if (typeof window.mqtt?.connect === 'function') return window.mqtt;
  const cdns = [
    'https://unpkg.com/mqtt@5.10.3/dist/mqtt.min.js',
    'https://cdn.jsdelivr.net/npm/mqtt@5.10.3/dist/mqtt.min.js',
  ];
  for (const url of cdns) {
    try {
      await loadScript(url);
      if (typeof window.mqtt?.connect === 'function') return window.mqtt;
    } catch {
      // Try next CDN
    }
  }
  throw new Error('Could not load MQTT signaling library.');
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
 * Deterministic host election:
 * 1) Highest hostPriority (when someone explicitly claims host), else
 * 2) Earliest joinedAt timestamp, breaking ties by lexical peer id.
 */
export function pickHostId(participantsMap) {
  let winner = null;
  for (const p of participantsMap.values()) {
    if (!winner) {
      winner = p;
      continue;
    }
    const pPrio = Number(p.hostPriority) || 0;
    const wPrio = Number(winner.hostPriority) || 0;
    if (pPrio !== wPrio) {
      if (pPrio > wPrio) winner = p;
      continue;
    }
    if (p.joinedAt !== winner.joinedAt) {
      if (p.joinedAt < winner.joinedAt) winner = p;
      continue;
    }
    if (p.id < winner.id) winner = p;
  }
  return winner ? winner.id : '';
}

/**
 * Serverless MQTT-over-WSS room transport for static hosting (Vercel / GitHub Pages).
 * Runs over standard HTTPS WebSockets so mobile 4G/5G networks join rooms instantly
 * regardless of who opens the room code first.
 */
export function createMqttTransport({ mqttApi, brokers, initialDelayMs = 450 } = {}) {
  const emitter = createEmitter();
  const brokerList = brokers || [
    'wss://broker.emqx.io:8084/mqtt',
    'wss://broker.hivemq.com:8884/mqtt',
  ];

  let client = null;
  let destroyed = false;
  let roomId = '';
  let baseTopic = '';
  const selfId = `u_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

  const state = {
    selfName: 'Guest',
    micEnabled: false,
    speaking: false,
    joinedAt: Date.now(),
    hostPriority: 0,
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
    seenMsgIds: new Set(),
  };

  function serializeParticipants() {
    return Array.from(state.participants.values()).map((p) => ({
      ...p,
      isHost: p.id === state.hostId,
    }));
  }

  function selfPresencePayload() {
    return JSON.stringify({
      id: selfId,
      name: state.selfName,
      micEnabled: state.micEnabled,
      speaking: state.speaking,
      joinedAt: state.joinedAt,
      hostPriority: state.hostPriority,
    });
  }

  function publishSelfPresence() {
    if (!client || !baseTopic || destroyed) return;
    client.publish(`${baseTopic}/presence/${selfId}`, selfPresencePayload(), {
      retain: true,
      qos: 1,
    });
  }

  function handlePresenceMessage(peerId, rawText, notifyJoinLeave) {
    if (!rawText) {
      const leaving = state.participants.get(peerId);
      if (!leaving) return;
      state.participants.delete(peerId);
      const prevHost = state.hostId;
      state.hostId = pickHostId(state.participants);
      const hostChanged = prevHost !== state.hostId;

      if (hostChanged && state.hostId !== prevHost) {
        state.streamActive = false;
      }

      if (notifyJoinLeave) {
        emitter.trigger('participant-left', {
          participantId: peerId,
          hostId: state.hostId,
          hostChanged,
          participants: serializeParticipants(),
          systemMessage: {
            id: `sys-leave-${Date.now()}-${peerId}`,
            senderId: 'system',
            senderName: 'System',
            text: `${leaving.name} left the party.`,
            timestamp: Date.now(),
            system: true,
          },
        });
      }
      return;
    }

    let data;
    try {
      data = JSON.parse(rawText);
    } catch {
      return;
    }
    if (!data?.id) return;

    const existing = state.participants.get(peerId);
    const participant = {
      id: data.id,
      name: normalizeName(data.name),
      micEnabled: Boolean(data.micEnabled),
      speaking: Boolean(data.speaking) && Boolean(data.micEnabled),
      joinedAt: Number(data.joinedAt) || Date.now(),
      hostPriority: Number(data.hostPriority) || 0,
    };
    state.participants.set(peerId, participant);

    const prevHost = state.hostId;
    state.hostId = pickHostId(state.participants);

    if (!existing) {
      if (notifyJoinLeave && peerId !== selfId) {
        emitter.trigger('participant-joined', {
          participant: { ...participant, isHost: participant.id === state.hostId },
          systemMessage: {
            id: `sys-join-${Date.now()}-${peerId}`,
            senderId: 'system',
            senderName: 'System',
            text: `${participant.name} joined the party.`,
            timestamp: Date.now(),
            system: true,
          },
        });
      }
    } else if (notifyJoinLeave && peerId !== selfId) {
      if (existing.micEnabled !== participant.micEnabled) {
        emitter.trigger('participant-mic-updated', {
          participantId: peerId,
          micEnabled: participant.micEnabled,
        });
      }
      if (existing.speaking !== participant.speaking) {
        emitter.trigger('participant-speaking', {
          participantId: peerId,
          speaking: participant.speaking,
        });
      }
    }

    if (notifyJoinLeave && prevHost && state.hostId !== prevHost) {
      const newHost = state.participants.get(state.hostId);
      state.streamActive = false;
      emitter.trigger('host-changed', {
        hostId: state.hostId,
        participants: serializeParticipants(),
        systemMessage: newHost
          ? {
              id: `sys-host-${Date.now()}`,
              senderId: 'system',
              senderName: 'System',
              text: `${newHost.name} is now the host.`,
              timestamp: Date.now(),
              system: true,
            }
          : null,
      });
    }
  }

  function connectBroker(mqtt, url) {
    return new Promise((resolve, reject) => {
      let settled = false;
      const c = mqtt.connect(url, {
        clientId: `mg_${selfId}`,
        clean: true,
        keepalive: 30,
        reconnectPeriod: 2000,
        connectTimeout: 7000,
        will: {
          topic: `${baseTopic}/presence/${selfId}`,
          payload: '',
          retain: true,
          qos: 1,
        },
      });

      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          try { c.end(true); } catch {}
          reject(new Error(`Timeout connecting to ${url}`));
        }
      }, 7500);

      c.on('connect', () => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(c);
        }
      });

      c.on('error', (err) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          try { c.end(true); } catch {}
          reject(err);
        }
      });
    });
  }

  async function joinRoom(payload, ack) {
    const cleanRoom = normalizeRoomId(payload?.roomId);
    if (!cleanRoom) {
      ack?.({ ok: false, error: 'Please enter a valid room code.' });
      return;
    }

    roomId = cleanRoom;
    baseTopic = `movie-gang-corn/v1/${roomId}`;
    state.selfName = normalizeName(payload?.name);
    state.micEnabled = Boolean(payload?.micEnabled);
    state.speaking = false;
    state.joinedAt = Date.now();
    state.hostPriority = 0;
    state.participants.clear();

    let mqtt;
    try {
      mqtt = mqttApi || (await ensureMqtt());
    } catch (err) {
      ack?.({ ok: false, error: err?.message || 'Could not load room transport.' });
      return;
    }

    let connectedClient = null;
    for (const brokerUrl of brokerList) {
      try {
        connectedClient = await connectBroker(mqtt, brokerUrl);
        break;
      } catch {
        // Try next broker
      }
    }

    if (!connectedClient || destroyed) {
      ack?.({
        ok: false,
        error: 'Could not reach signaling server. Check your internet connection and try again.',
      });
      return;
    }

    client = connectedClient;
    let initialReady = false;

    client.on('message', (topic, messageBuf) => {
      if (destroyed) return;
      const text = typeof messageBuf === 'string' ? messageBuf : messageBuf.toString();

      if (topic.startsWith(`${baseTopic}/presence/`)) {
        const peerId = topic.slice(`${baseTopic}/presence/`.length);
        handlePresenceMessage(peerId, text, initialReady);
        return;
      }

      if (!text) return;
      let parsed;
      try {
        parsed = JSON.parse(text);
      } catch {
        return;
      }

      if (topic === `${baseTopic}/signal/${selfId}`) {
        emitter.trigger('webrtc-signal', parsed);
        return;
      }

      if (topic === `${baseTopic}/chat`) {
        if (parsed.id && state.seenMsgIds.has(parsed.id)) return;
        if (parsed.id) state.seenMsgIds.add(parsed.id);
        emitter.trigger('chat-message', parsed);
        return;
      }

      if (topic === `${baseTopic}/stream`) {
        if (parsed.senderId === selfId) return;
        state.streamActive = Boolean(parsed.active);
        if (parsed.mediaState) state.mediaState = parsed.mediaState;
        if (parsed.type === 'status') {
          emitter.trigger('stream-status-updated', {
            active: state.streamActive,
            mediaState: state.mediaState,
          });
        } else if (parsed.type === 'sync') {
          emitter.trigger('playback-sync-updated', state.mediaState);
        }
      }
    });

    client.subscribe(
      [
        `${baseTopic}/presence/+`,
        `${baseTopic}/chat`,
        `${baseTopic}/stream`,
        `${baseTopic}/signal/${selfId}`,
      ],
      { qos: 1 },
      (subErr) => {
        if (subErr) {
          ack?.({ ok: false, error: 'Failed to join room channel.' });
          return;
        }

        // Wait briefly to gather retained room presence before announcing self
        setTimeout(() => {
          if (destroyed) return;
          const selfEntry = {
            id: selfId,
            name: state.selfName,
            micEnabled: state.micEnabled,
            speaking: false,
            joinedAt: state.joinedAt,
            hostPriority: state.hostPriority,
          };
          state.participants.set(selfId, selfEntry);
          state.hostId = pickHostId(state.participants);
          initialReady = true;

          publishSelfPresence();

          ack?.({
            ok: true,
            roomId,
            selfId,
            hostId: state.hostId,
            streamActive: state.streamActive,
            mediaState: state.mediaState,
            participants: serializeParticipants(),
            chatHistory: [
              {
                id: `sys-welcome-${Date.now()}`,
                senderId: 'system',
                senderName: 'System',
                text: `Connected to room ${roomId}.`,
                timestamp: Date.now(),
                system: true,
              },
            ],
          });
        }, initialDelayMs);
      }
    );
  }

  function clearRetainedPresence() {
    if (!client || !baseTopic) return;
    try {
      client.publish(`${baseTopic}/presence/${selfId}`, '', { retain: true, qos: 1 });
      if (state.hostId === selfId) {
        client.publish(`${baseTopic}/stream`, '', { retain: true, qos: 1 });
      }
    } catch {}
  }

  if (typeof window !== 'undefined') {
    window.addEventListener('beforeunload', clearRetainedPresence);
  }

  setTimeout(() => {
    if (!destroyed) emitter.trigger('connect');
  }, 0);

  return {
    mode: 'mqtt',
    on(event, handler) {
      emitter.on(event, handler);
    },
    emit(event, payload = {}, ack) {
      if (event === 'join-room') {
        joinRoom(payload, ack);
        return;
      }
      if (!client || !baseTopic || destroyed) return;

      if (event === 'webrtc-signal') {
        const { targetId, channel, data } = payload;
        if (!targetId || !data) return;
        client.publish(
          `${baseTopic}/signal/${targetId}`,
          JSON.stringify({ fromId: selfId, channel, data }),
          { qos: 1 }
        );
      } else if (event === 'mic-state') {
        state.micEnabled = Boolean(payload.micEnabled);
        if (!state.micEnabled) state.speaking = false;
        const me = state.participants.get(selfId);
        if (me) {
          me.micEnabled = state.micEnabled;
          me.speaking = state.speaking;
        }
        publishSelfPresence();
      } else if (event === 'speaking-state') {
        const next = Boolean(payload.speaking) && state.micEnabled;
        if (state.speaking === next) return;
        state.speaking = next;
        const me = state.participants.get(selfId);
        if (me) me.speaking = next;
        publishSelfPresence();
      } else if (event === 'stream-status') {
        if (state.hostId !== selfId) return;
        state.streamActive = Boolean(payload.active);
        state.mediaState = payload.mediaState || {
          title: '',
          currentTime: 0,
          duration: 0,
          paused: true,
          sourceMode: 'none',
        };
        client.publish(
          `${baseTopic}/stream`,
          JSON.stringify({
            type: 'status',
            senderId: selfId,
            active: state.streamActive,
            mediaState: state.mediaState,
          }),
          { retain: true, qos: 1 }
        );
      } else if (event === 'playback-sync') {
        if (state.hostId !== selfId) return;
        state.mediaState = { ...state.mediaState, ...payload };
        client.publish(
          `${baseTopic}/stream`,
          JSON.stringify({
            type: 'sync',
            senderId: selfId,
            active: state.streamActive,
            mediaState: state.mediaState,
          }),
          { retain: false, qos: 0 }
        );
      } else if (event === 'chat-message') {
        const cleaned = typeof payload.text === 'string' ? payload.text.trim().slice(0, MAX_CHAT_LENGTH) : '';
        if (!cleaned) {
          ack?.({ ok: false });
          return;
        }
        const message = {
          id: `${Date.now()}-${selfId}-${Math.random().toString(36).slice(2, 6)}`,
          senderId: selfId,
          senderName: state.selfName,
          text: cleaned,
          timestamp: Date.now(),
          system: false,
        };
        state.seenMsgIds.add(message.id);
        emitter.trigger('chat-message', message);
        client.publish(`${baseTopic}/chat`, JSON.stringify(message), { qos: 1 });
        ack?.({ ok: true, message });
      } else if (event === 'claim-host') {
        let highestPrio = 0;
        for (const p of state.participants.values()) {
          highestPrio = Math.max(highestPrio, Number(p.hostPriority) || 0);
        }
        state.hostPriority = highestPrio + 1;
        const me = state.participants.get(selfId);
        if (me) me.hostPriority = state.hostPriority;
        const prevHost = state.hostId;
        state.hostId = pickHostId(state.participants);
        state.streamActive = false;
        publishSelfPresence();
        if (prevHost !== state.hostId) {
          emitter.trigger('host-changed', {
            hostId: state.hostId,
            participants: serializeParticipants(),
            systemMessage: {
              id: `sys-claim-${Date.now()}`,
              senderId: 'system',
              senderName: 'System',
              text: `${state.selfName} took host controls.`,
              timestamp: Date.now(),
              system: true,
            },
          });
        }
      }
    },
    disconnect() {
      destroyed = true;
      if (typeof window !== 'undefined') {
        window.removeEventListener('beforeunload', clearRetainedPresence);
      }
      clearRetainedPresence();
      if (client) {
        try { client.end(true); } catch {}
        client = null;
      }
    },
  };
}

export async function createAutoTransport() {
  const ioFactory = await tryLoadSocketIO();
  if (ioFactory) {
    return createSocketIOTransport(ioFactory);
  }
  return createMqttTransport();
}
