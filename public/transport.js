const MAX_CHAT_LENGTH = 500;
const MAX_NAME_LENGTH = 24;

// Presence liveness: everyone re-publishes presence on a timer, and peers we have not
// heard from for PRESENCE_TTL_MS are dropped locally. This stops a "ghost" (a tab that
// died without the broker delivering its last-will) from staying host forever.
const PRESENCE_HEARTBEAT_MS = 15000;
const PRESENCE_TTL_MS = 75000;
const REACTION_MIN_INTERVAL_MS = 150;

// Chat history for late joiners over MQTT: a retained ring buffer of the last N messages
// (one retained topic per slot, slot = seq % N), ignored once older than the TTL.
export const CHAT_HISTORY_SLOTS = 30;
export const CHAT_HISTORY_TTL_MS = 3 * 60 * 60 * 1000;
const CLIENT_ID_RE = /^[\w-]{6,40}$/;

/** Quick reactions shown as floating emoji over the movie. Shared with server.js. */
export const REACTION_EMOJIS = [
  '\u{1F44D}', // thumbs up
  '\u{1F602}', // laughing
  '\u{1F62E}', // wow
  '\u2764\uFE0F', // heart
  '\u{1F525}', // fire
  '\u{1F44F}', // clap
  '\u{1F389}', // party popper
  '\u{1F622}', // crying
  '\u{1F914}', // thinking
  '\u{1F60D}', // heart eyes
  '\u{1F64C}', // raised hands
  '\u{1F4AF}', // 100
];

/**
 * Built-in ICE servers: STUN only. STUN lets two friendly networks find each other, but strict
 * networks (mobile carrier NAT, many Wi-Fi networks) need a TURN relay, which needs credentials,
 * so it is NOT hard-coded here: the old public relays (Open Relay / PeerJS) no longer respond.
 * Relays come from /api/ice (see lib/ice-providers.js and the README), or set
 * `window.MG_ICE_SERVERS = [...]` before the app loads (see public/ice-config.js).
 */
export const DEFAULT_ICE_SERVERS = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun.cloudflare.com:3478' },
];

export function getIceServers() {
  const custom = typeof window !== 'undefined' ? window.MG_ICE_SERVERS : null;
  return Array.isArray(custom) && custom.length > 0 ? custom : DEFAULT_ICE_SERVERS;
}

export function normalizeRoomId(raw) {
  if (typeof raw !== 'string') return '';
  return raw
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, '')
    .slice(0, 16);
}

// No 0/O/1/I/L so codes survive being read aloud or typed from a screenshot.
const ROOM_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

/**
 * Cryptographically random room code like "K7QM-4XR9" (8 chars from a 31-symbol alphabet,
 * ~8.5e11 combinations), so two parties picking a code never realistically collide and
 * a code can't be guessed. Uses rejection sampling to avoid modulo bias.
 */
export function generateRoomCode() {
  const cryptoApi = globalThis.crypto;
  const limit = 256 - (256 % ROOM_CODE_ALPHABET.length);
  let code = '';
  while (code.length < 8) {
    const bytes = new Uint8Array(16);
    cryptoApi.getRandomValues(bytes);
    for (const b of bytes) {
      if (b >= limit || code.length >= 8) continue;
      code += ROOM_CODE_ALPHABET[b % ROOM_CODE_ALPHABET.length];
    }
  }
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

export function normalizeName(raw) {
  if (typeof raw !== 'string') return 'Guest';
  const cleaned = raw.trim().replace(/\s+/g, ' ').slice(0, MAX_NAME_LENGTH);
  return cleaned || 'Guest';
}

/**
 * Accepts a bare room code OR a pasted invite link (…/?room=ABC123) and returns the
 * normalized room code. Lets people paste whatever they were sent.
 */
export function parseRoomInput(raw) {
  if (typeof raw !== 'string') return '';
  const text = raw.trim();
  const match = text.match(/[?&#]room=([^&#\s]+)/i);
  if (match) {
    try {
      return normalizeRoomId(decodeURIComponent(match[1]));
    } catch {
      return normalizeRoomId(match[1]);
    }
  }
  return normalizeRoomId(text);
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
      // 'connect' is announced once. A listener attached after that would wait forever (the join
      // never starts), so replay it. Handler is attached first, so it can't be delivered twice.
      if (event === 'connect' && socket.connected) queueMicrotask(() => handler());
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
export function createMqttTransport({
  mqttApi,
  brokers,
  initialDelayMs = 450,
  heartbeatMs = PRESENCE_HEARTBEAT_MS,
  presenceTtlMs = PRESENCE_TTL_MS,
} = {}) {
  const emitter = createEmitter();
  const brokerList = brokers || [
    'wss://broker.emqx.io:8084/mqtt',
    'wss://broker.hivemq.com:8884/mqtt',
  ];

  let client = null;
  let destroyed = false;
  let roomId = '';
  let baseTopic = '';
  let connectionState = 'connecting';
  let heartbeatTimer = null;
  let lastReactionAt = 0;
  /** peerId -> local time we last heard that peer's presence (retained or live) */
  const lastSeen = new Map();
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
    chatSeq: 0,
  };
  /** Own messages already surfaced to the UI (a retried send must not render twice). */
  const deliveredOwnIds = new Set();
  let historyBuffer = [];

  /** Validate/normalise a chat message from the wire. Peers can never mark a message as system. */
  function sanitizeChatMessage(raw) {
    if (!raw || typeof raw !== 'object') return null;
    if (typeof raw.id !== 'string' || !raw.id || typeof raw.text !== 'string') return null;
    const text = raw.text.slice(0, MAX_CHAT_LENGTH);
    if (!text.trim()) return null;
    const message = {
      id: raw.id.slice(0, 120),
      senderId: typeof raw.senderId === 'string' ? raw.senderId.slice(0, 80) : '',
      senderName: normalizeName(raw.senderName),
      text,
      timestamp: Number.isFinite(raw.timestamp) ? raw.timestamp : Date.now(),
      system: false,
      seq: Number.isInteger(raw.seq) && raw.seq >= 0 ? raw.seq : 0,
    };
    if (typeof raw.clientId === 'string' && CLIENT_ID_RE.test(raw.clientId)) {
      message.clientId = raw.clientId;
    }
    return message;
  }

  function historyTopic(seq) {
    return `${baseTopic}/hist/${seq % CHAT_HISTORY_SLOTS}`;
  }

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

  function setConnectionState(next) {
    if (connectionState === next || destroyed) return;
    connectionState = next;
    emitter.trigger('connection-state', next);
  }

  /** Locally drop peers whose heartbeat stopped (ghost tabs); never touches the broker. */
  function prunePresence() {
    if (connectionState !== 'connected') return;
    const now = Date.now();
    for (const peerId of Array.from(state.participants.keys())) {
      if (peerId === selfId) continue;
      if (now - (lastSeen.get(peerId) || 0) > presenceTtlMs) {
        handlePresenceMessage(peerId, '', true);
      }
    }
  }

  function handlePresenceMessage(peerId, rawText, notifyJoinLeave) {
    if (!rawText) {
      lastSeen.delete(peerId);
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

    lastSeen.set(peerId, Date.now());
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
    for (let i = 0; i < brokerList.length; i += 1) {
      emitter.trigger('status', i === 0 ? 'Connecting to room server...' : 'Trying backup server...');
      try {
        connectedClient = await connectBroker(mqtt, brokerList[i]);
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
    emitter.trigger('status', 'Joining room...');
    setConnectionState('connected');

    // Mobile networks drop often. The broker fires our last-will (clearing our retained
    // presence) on an unclean drop, so we MUST re-announce ourselves after reconnecting
    // or everyone else would think we left while we are still here.
    client.on('offline', () => setConnectionState('reconnecting'));
    client.on('reconnect', () => setConnectionState('reconnecting'));
    client.on('close', () => setConnectionState('reconnecting'));
    client.on('connect', () => {
      for (const id of state.participants.keys()) lastSeen.set(id, Date.now());
      setConnectionState('connected');
      if (initialReady) publishSelfPresence();
    });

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

      if (topic.startsWith(`${baseTopic}/hist/`)) {
        // Retained history only matters while joining; afterwards live /chat delivers messages.
        if (initialReady) return;
        const msg = sanitizeChatMessage(parsed);
        if (!msg) return;
        if (Date.now() - msg.timestamp > CHAT_HISTORY_TTL_MS) {
          // Stale slot from an old party: tidy it up so it doesn't linger on the broker.
          try { client.publish(topic, '', { retain: true, qos: 1 }); } catch {}
          return;
        }
        state.chatSeq = Math.max(state.chatSeq, msg.seq);
        if (!state.seenMsgIds.has(msg.id)) {
          state.seenMsgIds.add(msg.id);
          historyBuffer.push(msg);
        }
        return;
      }

      if (topic === `${baseTopic}/typing`) {
        if (parsed.senderId === selfId || typeof parsed.senderId !== 'string') return;
        emitter.trigger('participant-typing', {
          participantId: parsed.senderId,
          name: normalizeName(parsed.senderName),
          typing: Boolean(parsed.typing),
        });
        return;
      }

      if (topic === `${baseTopic}/signal/${selfId}`) {
        emitter.trigger('webrtc-signal', parsed);
        return;
      }

      if (topic === `${baseTopic}/react`) {
        if (parsed.senderId === selfId || !REACTION_EMOJIS.includes(parsed.emoji)) return;
        emitter.trigger('reaction', {
          senderId: parsed.senderId,
          senderName: normalizeName(parsed.senderName),
          emoji: parsed.emoji,
        });
        return;
      }

      if (topic === `${baseTopic}/chat`) {
        const msg = sanitizeChatMessage(parsed);
        if (!msg) return;
        if (state.seenMsgIds.has(msg.id)) return;
        state.seenMsgIds.add(msg.id);
        state.chatSeq = Math.max(state.chatSeq, msg.seq);
        emitter.trigger('chat-message', msg);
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
        `${baseTopic}/hist/+`,
        `${baseTopic}/typing`,
        `${baseTopic}/react`,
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
          if (heartbeatTimer) clearInterval(heartbeatTimer);
          heartbeatTimer = setInterval(() => {
            if (destroyed || !client) return;
            if (connectionState === 'connected') publishSelfPresence();
            prunePresence();
          }, heartbeatMs);

          const pastMessages = historyBuffer
            .slice()
            .sort((a, b) => a.timestamp - b.timestamp || a.seq - b.seq);
          historyBuffer = [];

          ack?.({
            ok: true,
            roomId,
            selfId,
            hostId: state.hostId,
            streamActive: state.streamActive,
            mediaState: state.mediaState,
            participants: serializeParticipants(),
            chatHistory: [
              ...pastMessages,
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
      // Last one out wipes the retained chat so a finished party doesn't linger on the broker.
      if (state.chatSeq > 0 && state.participants.size <= 1) {
        for (let slot = 0; slot < CHAT_HISTORY_SLOTS; slot += 1) {
          client.publish(`${baseTopic}/hist/${slot}`, '', { retain: true, qos: 1 });
        }
      }
    } catch {}
  }

  if (typeof window !== 'undefined') {
    window.addEventListener('beforeunload', clearRetainedPresence);
  }

  // 'connect' is announced once, on the next tick. Listeners attached AFTER that must still hear it,
  // otherwise the join never starts and the UI sits on "Joining..." forever.
  let connectAnnounced = false;
  setTimeout(() => {
    if (destroyed) return;
    connectAnnounced = true;
    emitter.trigger('connect');
  }, 0);

  return {
    mode: 'mqtt',
    on(event, handler) {
      emitter.on(event, handler);
      if (event === 'connect' && connectAnnounced) {
        queueMicrotask(() => {
          if (!destroyed) handler();
        });
      }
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
        const clientId =
          typeof payload.clientId === 'string' && CLIENT_ID_RE.test(payload.clientId)
            ? payload.clientId
            : '';
        // Same clientId => same message id, so a retry is deduped by every receiver.
        const id = clientId
          ? `${selfId}-${clientId}`
          : `${Date.now()}-${selfId}-${Math.random().toString(36).slice(2, 6)}`;
        state.chatSeq += 1;
        const message = {
          id,
          clientId: clientId || undefined,
          senderId: selfId,
          senderName: state.selfName,
          text: cleaned,
          timestamp: Date.now(),
          system: false,
          seq: state.chatSeq,
        };
        const body = JSON.stringify(message);
        state.seenMsgIds.add(id);

        // Only report "sent" once the broker confirmed it (QoS 1 PUBACK), not optimistically.
        client.publish(`${baseTopic}/chat`, body, { qos: 1 }, (err) => {
          if (destroyed) return;
          if (err) {
            ack?.({ ok: false, error: 'Message was not delivered.' });
            return;
          }
          if (!deliveredOwnIds.has(id)) {
            deliveredOwnIds.add(id);
            emitter.trigger('chat-message', message);
          }
          ack?.({ ok: true, message });
        });
        // Retained ring buffer for people who join later (best effort).
        client.publish(historyTopic(message.seq), body, { retain: true, qos: 1 });
      } else if (event === 'typing') {
        client.publish(
          `${baseTopic}/typing`,
          JSON.stringify({
            senderId: selfId,
            senderName: state.selfName,
            typing: Boolean(payload.typing),
          }),
          { qos: 0 }
        );
      } else if (event === 'reaction') {
        const now = Date.now();
        if (now - lastReactionAt < REACTION_MIN_INTERVAL_MS) return;
        if (!REACTION_EMOJIS.includes(payload.emoji)) return;
        lastReactionAt = now;
        const reaction = { senderId: selfId, senderName: state.selfName, emoji: payload.emoji };
        emitter.trigger('reaction', reaction);
        client.publish(`${baseTopic}/react`, JSON.stringify(reaction), { qos: 0 });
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
      if (heartbeatTimer) {
        clearInterval(heartbeatTimer);
        heartbeatTimer = null;
      }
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
