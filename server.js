import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { Server } from 'socket.io';
import { REACTION_EMOJIS } from './public/transport.js';
import { resolveIceServers } from './lib/ice-providers.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const MAX_CHAT_HISTORY = 50;
const MAX_CHAT_LENGTH = 500;
const MAX_NAME_LENGTH = 24;
const REACTION_MIN_INTERVAL_MS = 150;
const TYPING_MIN_INTERVAL_MS = 400;
const CLIENT_ID_RE = /^[\w-]{6,40}$/;

/**
 * Sanitize a room code into uppercase URL-safe characters.
 * @param {string} raw
 * @returns {string}
 */
export function normalizeRoomId(raw) {
  if (typeof raw !== 'string') return '';
  return raw
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, '')
    .slice(0, 16);
}

/**
 * Sanitize a display name.
 * @param {string} raw
 * @returns {string}
 */
export function normalizeName(raw) {
  if (typeof raw !== 'string') return 'Guest';
  const cleaned = raw.trim().replace(/\s+/g, ' ').slice(0, MAX_NAME_LENGTH);
  return cleaned || 'Guest';
}

/**
 * Build ICE server list from environment variables with public STUN defaults.
 * @returns {RTCIceServer[]}
 */
export function buildIceServers() {
  const servers = [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
  ];

  if (process.env.TURN_URL) {
    const turnServer = { urls: process.env.TURN_URL };
    if (process.env.TURN_USERNAME) turnServer.username = process.env.TURN_USERNAME;
    if (process.env.TURN_CREDENTIAL) turnServer.credential = process.env.TURN_CREDENTIAL;
    servers.push(turnServer);
  }

  return servers;
}

/**
 * Create the Watch Party Express + Socket.IO server instance.
 */
export function createWatchPartyServer() {
  const app = express();
  const server = http.createServer(app);
  const io = new Server(server, {
    cors: { origin: false },
  });

  /** @type {Map<string, {
   *   id: string,
   *   hostId: string,
   *   streamActive: boolean,
   *   mediaState: { title: string, currentTime: number, duration: number, paused: boolean, sourceMode: string },
   *   participants: Map<string, { id: string, name: string, micEnabled: boolean, speaking: boolean }>,
   *   chatHistory: Array<{ id: string, senderId: string, senderName: string, text: string, timestamp: number, system?: boolean }>
   * }>} */
  const rooms = new Map();

  app.use(express.static(path.join(__dirname, 'public')));

  app.get('/health', (_req, res) => {
    res.json({ ok: true, rooms: rooms.size });
  });

  // Same shape as the Vercel function (api/ice.js): STUN + any TURN configured through env vars
  const sendIceConfig = async (_req, res) => {
    try {
      const { iceServers, relay, sources } = await resolveIceServers(process.env);
      res.json({ iceServers, relay, sources });
    } catch {
      res.json({ iceServers: buildIceServers(), relay: Boolean(process.env.TURN_URL), sources: [] });
    }
  };
  app.get('/api/ice-config', sendIceConfig);
  app.get('/api/ice', sendIceConfig);

  function serializeParticipants(room) {
    return Array.from(room.participants.values()).map((participant) => ({
      ...participant,
      isHost: participant.id === room.hostId,
    }));
  }

  function pushSystemMessage(room, text) {
    const entry = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      senderId: 'system',
      senderName: 'System',
      text,
      timestamp: Date.now(),
      system: true,
    };
    room.chatHistory.push(entry);
    if (room.chatHistory.length > MAX_CHAT_HISTORY) {
      room.chatHistory.shift();
    }
    return entry;
  }

  io.on('connection', (socket) => {
    let currentRoomId = null;

    socket.on('join-room', (payload = {}, ack) => {
      const roomId = normalizeRoomId(payload.roomId);
      if (!roomId) {
        if (typeof ack === 'function') ack({ ok: false, error: 'Please enter a valid room code.' });
        return;
      }

      if (currentRoomId && currentRoomId !== roomId) {
        leaveCurrentRoom();
      }

      let room = rooms.get(roomId);
      if (!room) {
        room = {
          id: roomId,
          hostId: socket.id,
          streamActive: false,
          mediaState: {
            title: '',
            currentTime: 0,
            duration: 0,
            paused: true,
            sourceMode: 'none',
          },
          participants: new Map(),
          chatHistory: [],
        };
        rooms.set(roomId, room);
      }

      const name = normalizeName(payload.name);
      const micEnabled = Boolean(payload.micEnabled);
      const participant = {
        id: socket.id,
        name,
        micEnabled,
        speaking: false,
      };

      room.participants.set(socket.id, participant);
      currentRoomId = roomId;
      socket.join(roomId);

      const joinMsg = pushSystemMessage(room, `${name} joined the party.`);
      socket.to(roomId).emit('participant-joined', {
        participant: { ...participant, isHost: participant.id === room.hostId },
        systemMessage: joinMsg,
      });

      if (typeof ack === 'function') {
        ack({
          ok: true,
          roomId,
          selfId: socket.id,
          hostId: room.hostId,
          streamActive: room.streamActive,
          mediaState: room.mediaState,
          participants: serializeParticipants(room),
          chatHistory: room.chatHistory,
        });
      }
    });

    socket.on('webrtc-signal', ({ targetId, channel, data } = {}) => {
      if (!currentRoomId || !targetId || !data) return;
      if (channel !== 'voice' && channel !== 'stream') return;
      const room = rooms.get(currentRoomId);
      if (!room || !room.participants.has(targetId)) return;

      io.to(targetId).emit('webrtc-signal', {
        fromId: socket.id,
        channel,
        data,
      });
    });

    socket.on('mic-state', ({ micEnabled } = {}) => {
      if (!currentRoomId) return;
      const room = rooms.get(currentRoomId);
      const participant = room?.participants.get(socket.id);
      if (!participant) return;

      participant.micEnabled = Boolean(micEnabled);
      if (!participant.micEnabled) {
        participant.speaking = false;
      }

      io.to(currentRoomId).emit('participant-mic-updated', {
        participantId: socket.id,
        micEnabled: participant.micEnabled,
      });
    });

    socket.on('speaking-state', ({ speaking } = {}) => {
      if (!currentRoomId) return;
      const room = rooms.get(currentRoomId);
      const participant = room?.participants.get(socket.id);
      if (!participant) return;

      const nextSpeaking = Boolean(speaking) && participant.micEnabled;
      if (participant.speaking === nextSpeaking) return;
      participant.speaking = nextSpeaking;

      socket.to(currentRoomId).emit('participant-speaking', {
        participantId: socket.id,
        speaking: nextSpeaking,
      });
    });

    socket.on('stream-status', ({ active, mediaState } = {}) => {
      if (!currentRoomId) return;
      const room = rooms.get(currentRoomId);
      if (!room || room.hostId !== socket.id) return;

      room.streamActive = Boolean(active);
      if (mediaState && typeof mediaState === 'object') {
        room.mediaState = {
          title: typeof mediaState.title === 'string' ? mediaState.title.slice(0, 140) : room.mediaState.title,
          currentTime: Number.isFinite(mediaState.currentTime) ? mediaState.currentTime : 0,
          duration: Number.isFinite(mediaState.duration) ? mediaState.duration : 0,
          paused: typeof mediaState.paused === 'boolean' ? mediaState.paused : room.mediaState.paused,
          sourceMode: typeof mediaState.sourceMode === 'string' ? mediaState.sourceMode : room.mediaState.sourceMode,
        };
      } else if (!room.streamActive) {
        room.mediaState = {
          title: '',
          currentTime: 0,
          duration: 0,
          paused: true,
          sourceMode: 'none',
        };
      }

      socket.to(currentRoomId).emit('stream-status-updated', {
        active: room.streamActive,
        mediaState: room.mediaState,
      });
    });

    socket.on('playback-sync', (mediaState = {}) => {
      if (!currentRoomId) return;
      const room = rooms.get(currentRoomId);
      if (!room || room.hostId !== socket.id) return;

      room.mediaState = {
        title: typeof mediaState.title === 'string' ? mediaState.title.slice(0, 140) : room.mediaState.title,
        currentTime: Number.isFinite(mediaState.currentTime) ? mediaState.currentTime : room.mediaState.currentTime,
        duration: Number.isFinite(mediaState.duration) ? mediaState.duration : room.mediaState.duration,
        paused: typeof mediaState.paused === 'boolean' ? mediaState.paused : room.mediaState.paused,
        sourceMode: typeof mediaState.sourceMode === 'string' ? mediaState.sourceMode : room.mediaState.sourceMode,
      };

      socket.to(currentRoomId).emit('playback-sync-updated', room.mediaState);
    });

    socket.on('chat-message', ({ text, clientId } = {}, ack) => {
      if (!currentRoomId) {
        if (typeof ack === 'function') ack({ ok: false, error: 'Not in a room.' });
        return;
      }
      const room = rooms.get(currentRoomId);
      const participant = room?.participants.get(socket.id);
      if (!room || !participant) {
        if (typeof ack === 'function') ack({ ok: false, error: 'Not in a room.' });
        return;
      }

      const cleaned = typeof text === 'string' ? text.trim().slice(0, MAX_CHAT_LENGTH) : '';
      if (!cleaned) {
        if (typeof ack === 'function') ack({ ok: false });
        return;
      }

      // A retry of a message the server already accepted must not post twice.
      const safeClientId = typeof clientId === 'string' && CLIENT_ID_RE.test(clientId) ? clientId : '';
      if (safeClientId) {
        const existing = room.chatHistory.find(
          (m) => m.clientId === safeClientId && m.senderId === socket.id
        );
        if (existing) {
          if (typeof ack === 'function') ack({ ok: true, message: existing, duplicate: true });
          return;
        }
      }

      const message = {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        clientId: safeClientId || undefined,
        senderId: socket.id,
        senderName: participant.name,
        text: cleaned,
        timestamp: Date.now(),
        system: false,
      };

      room.chatHistory.push(message);
      if (room.chatHistory.length > MAX_CHAT_HISTORY) {
        room.chatHistory.shift();
      }

      io.to(currentRoomId).emit('chat-message', message);
      if (typeof ack === 'function') ack({ ok: true, message });
    });

    let lastTypingAt = 0;
    socket.on('typing', ({ typing } = {}) => {
      if (!currentRoomId) return;
      const participant = rooms.get(currentRoomId)?.participants.get(socket.id);
      if (!participant) return;

      const isTyping = Boolean(typing);
      const now = Date.now();
      if (isTyping && now - lastTypingAt < TYPING_MIN_INTERVAL_MS) return;
      if (isTyping) lastTypingAt = now;

      socket.to(currentRoomId).emit('participant-typing', {
        participantId: socket.id,
        name: participant.name,
        typing: isTyping,
      });
    });

    let lastReactionAt = 0;
    socket.on('reaction', ({ emoji } = {}) => {
      if (!currentRoomId || !REACTION_EMOJIS.includes(emoji)) return;
      const now = Date.now();
      if (now - lastReactionAt < REACTION_MIN_INTERVAL_MS) return;
      const participant = rooms.get(currentRoomId)?.participants.get(socket.id);
      if (!participant) return;
      lastReactionAt = now;

      io.to(currentRoomId).emit('reaction', {
        senderId: socket.id,
        senderName: participant.name,
        emoji,
      });
    });

    socket.on('transfer-host', ({ targetId } = {}) => {
      if (!currentRoomId || !targetId) return;
      const room = rooms.get(currentRoomId);
      if (!room || room.hostId !== socket.id || !room.participants.has(targetId)) return;

      room.hostId = targetId;
      room.streamActive = false;
      room.mediaState = { title: '', currentTime: 0, duration: 0, paused: true, sourceMode: 'none' };

      const newHost = room.participants.get(targetId);
      const sysMsg = pushSystemMessage(room, `${newHost.name} is now the host.`);

      io.to(currentRoomId).emit('host-changed', {
        hostId: room.hostId,
        participants: serializeParticipants(room),
        systemMessage: sysMsg,
      });
    });

    function leaveCurrentRoom() {
      if (!currentRoomId) return;
      const roomId = currentRoomId;
      currentRoomId = null;

      const room = rooms.get(roomId);
      if (!room) return;

      const leaving = room.participants.get(socket.id);
      room.participants.delete(socket.id);
      socket.leave(roomId);

      if (room.participants.size === 0) {
        rooms.delete(roomId);
        return;
      }

      let hostChanged = false;
      if (room.hostId === socket.id) {
        const nextHost = room.participants.values().next().value;
        room.hostId = nextHost.id;
        room.streamActive = false;
        room.mediaState = { title: '', currentTime: 0, duration: 0, paused: true, sourceMode: 'none' };
        hostChanged = true;
      }

      const leaveMsg = leaving ? pushSystemMessage(room, `${leaving.name} left the party.`) : null;

      io.to(roomId).emit('participant-left', {
        participantId: socket.id,
        hostId: room.hostId,
        hostChanged,
        participants: serializeParticipants(room),
        systemMessage: leaveMsg,
      });
    }

    socket.on('disconnect', () => {
      leaveCurrentRoom();
    });
  });

  return { app, server, io, rooms };
}

const isMainModule = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isMainModule) {
  const port = Number(process.env.PORT) || 3000;
  const { server } = createWatchPartyServer();
  server.listen(port, () => {
    console.log(`DDfans Watch Party listening on http://localhost:${port}`);
  });
}
