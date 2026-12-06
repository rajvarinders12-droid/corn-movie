import {
  createAutoTransport,
  generateRoomCode,
  getIceServers,
  parseRoomInput,
  REACTION_EMOJIS,
} from './transport.js';

const lobbyView = document.getElementById('lobbyView');
const partyView = document.getElementById('partyView');
const joinForm = document.getElementById('joinForm');
const nameInput = document.getElementById('nameInput');
const roomInput = document.getElementById('roomInput');
const generateRoomBtn = document.getElementById('generateRoomBtn');
const joinMicCheckbox = document.getElementById('joinMicCheckbox');
const lobbyError = document.getElementById('lobbyError');
const joinBtn = document.getElementById('joinBtn');

const roomCodeLabel = document.getElementById('roomCodeLabel');
const copyInviteBtn = document.getElementById('copyInviteBtn');
const roleBadge = document.getElementById('roleBadge');
const claimHostBtn = document.getElementById('claimHostBtn');
const participantsBar = document.getElementById('participantsBar');
const leaveBtn = document.getElementById('leaveBtn');

const hostControlsBar = document.getElementById('hostControlsBar');
const movieFileInput = document.getElementById('movieFileInput');
const pickFileBtn = document.getElementById('pickFileBtn');
const shareTabBtn = document.getElementById('shareTabBtn');
const qualitySelect = document.getElementById('qualitySelect');
const stopStreamBtn = document.getElementById('stopStreamBtn');
const streamInfoText = document.getElementById('streamInfoText');

const soundWarningBanner = document.getElementById('soundWarningBanner');
const soundWarningText = document.getElementById('soundWarningText');
const dismissWarningBtn = document.getElementById('dismissWarningBtn');

const playerStage = document.getElementById('playerStage');
const videoViewport = document.querySelector('.video-viewport');
const movieVideo = document.getElementById('movieVideo');
const waitingOverlay = document.getElementById('waitingOverlay');
const waitingTitle = document.getElementById('waitingTitle');
const waitingSubtitle = document.getElementById('waitingSubtitle');
const soundUnlockOverlay = document.getElementById('soundUnlockOverlay');
const unlockSoundBtn = document.getElementById('unlockSoundBtn');

const chatPanel = document.getElementById('chatPanel');
const closeChatBtn = document.getElementById('closeChatBtn');
const chatMessages = document.getElementById('chatMessages');
const chatForm = document.getElementById('chatForm');
const chatInput = document.getElementById('chatInput');
const chatToastContainer = document.getElementById('chatToastContainer');
const unreadBadge = document.getElementById('unreadBadge');

const currentTimeLabel = document.getElementById('currentTimeLabel');
const durationLabel = document.getElementById('durationLabel');
const seekSlider = document.getElementById('seekSlider');
const playPauseBtn = document.getElementById('playPauseBtn');
const back10Btn = document.getElementById('back10Btn');
const fwd10Btn = document.getElementById('fwd10Btn');
const nowPlayingLabel = document.getElementById('nowPlayingLabel');

const movieMuteBtn = document.getElementById('movieMuteBtn');
const movieVolSlider = document.getElementById('movieVolSlider');
const voiceVolSlider = document.getElementById('voiceVolSlider');
const autoDuckBtn = document.getElementById('autoDuckBtn');
const micToggleBtn = document.getElementById('micToggleBtn');
const fitModeBtn = document.getElementById('fitModeBtn');
const chatToggleBtn = document.getElementById('chatToggleBtn');
const fullscreenBtn = document.getElementById('fullscreenBtn');
const remoteVoiceContainer = document.getElementById('remoteVoiceContainer');
const inviteBanner = document.getElementById('inviteBanner');
const connectionBadge = document.getElementById('connectionBadge');
const reactionBar = document.getElementById('reactionBar');
const reactionLayer = document.getElementById('reactionLayer');
const toastContainer = document.getElementById('toastContainer');

const state = {
  socket: null,
  roomId: '',
  selfId: '',
  hostId: '',
  iceServers: getIceServers(),
  participants: new Map(),

  // Voice mesh (bidirectional mic audio)
  voicePeers: new Map(),
  localMicStream: null,
  micEnabled: false,
  micAnalyserCtx: null,
  micCheckTimer: null,
  localSpeaking: false,

  // Movie stream (Host -> Viewers)
  streamPeers: new Map(),
  hostStream: null,
  hostDisplayStream: null,
  hostFileUrl: null,
  sourceMode: 'none', // 'none' | 'file' | 'tab'
  movieTitle: '',
  streamActive: false,
  remoteMediaState: {
    title: '',
    currentTime: 0,
    duration: 0,
    paused: true,
    sourceMode: 'none',
  },
  viewerRemoteStream: null,
  syncTimer: null,
  silentCheckTimer: null,

  // Host Web Audio graph (keeps friend's stream at 100% even if host turns down own speakers)
  audioCtx: null,
  mediaSourceNode: null,
  hostLocalGain: null,
  remoteAudioDest: null,
  hostAudioAnalyser: null,

  // Volume & UI prefs
  streamMaxBitrate: 8_000_000,
  movieVolume: 1,
  movieMuted: false,
  voiceVolume: 1,
  autoDuck: true,
  chatOpen: true,
  unreadCount: 0,
  isSeeking: false,
  idleTimer: null,
};

function isHost() {
  return Boolean(state.selfId && state.hostId && state.selfId === state.hostId);
}

function formatTime(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '00:00';
  const total = Math.floor(seconds);
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return hrs > 0 ? `${hrs}:${pad(mins)}:${pad(secs)}` : `${pad(mins)}:${pad(secs)}`;
}

function showWarning(message) {
  soundWarningText.textContent = message;
  soundWarningBanner.hidden = false;
}

function hideWarning() {
  soundWarningBanner.hidden = true;
}

/* ==================== UX helpers: toasts, prefs, status, reactions ==================== */

const PREFS_KEY = 'movieGang.prefs.v1';
const BASE_TITLE = document.title;
let hiddenUnread = 0;
let lastConnKind = null;
let wakeLock = null;

function loadPrefs() {
  try {
    return JSON.parse(localStorage.getItem(PREFS_KEY)) || {};
  } catch {
    return {};
  }
}

function savePrefs() {
  try {
    localStorage.setItem(
      PREFS_KEY,
      JSON.stringify({
        name: nameInput.value.trim().slice(0, 24),
        mic: joinMicCheckbox.checked,
        movieVolume: state.movieVolume,
        voiceVolume: state.voiceVolume,
        autoDuck: state.autoDuck,
      })
    );
  } catch {
    // Storage unavailable (private mode) - preferences just won't persist
  }
}

function showToast(text, kind = 'info', ms = 3200) {
  const el = document.createElement('div');
  el.className = `toast toast-${kind}`;
  el.textContent = text;
  toastContainer.appendChild(el);
  while (toastContainer.children.length > 3) toastContainer.firstElementChild.remove();
  setTimeout(() => {
    el.classList.add('is-leaving');
    setTimeout(() => el.remove(), 260);
  }, ms);
}

function setJoining(joining, label) {
  joinBtn.disabled = joining;
  joinBtn.classList.toggle('is-loading', joining);
  joinForm.classList.toggle('is-joining', joining);
  joinBtn.textContent = joining ? label || 'Joining...' : 'Join Watch Party';
}

function updateDocTitle() {
  if (partyView.hidden) {
    document.title = BASE_TITLE;
    return;
  }
  const prefix = hiddenUnread > 0 ? `(${hiddenUnread}) ` : '';
  document.title = `${prefix}Room ${state.roomId} - Movie Gang`;
}

function applyConnectionState(kind) {
  if (kind === lastConnKind) return;
  const prev = lastConnKind;
  lastConnKind = kind;
  if (!kind) {
    connectionBadge.hidden = true;
    return;
  }
  connectionBadge.hidden = false;
  connectionBadge.className = `connection-badge is-${kind}`;
  connectionBadge.textContent = { online: 'Online', reconnecting: 'Reconnecting...', offline: 'Offline' }[kind];
  if (kind === 'reconnecting') showToast('Connection lost. Reconnecting...', 'warn', 4000);
  else if (kind === 'offline') showToast('You are offline.', 'error', 4000);
  else if (kind === 'online' && prev && prev !== 'online') showToast('Back online.', 'success', 2200);
}

async function acquireWakeLock() {
  try {
    if ('wakeLock' in navigator && !wakeLock) {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => {
        wakeLock = null;
      });
    }
  } catch {
    // Not supported / denied - screen may dim, which is harmless
  }
}

function releaseWakeLock() {
  wakeLock?.release().catch(() => {});
  wakeLock = null;
}

function buildReactionBar() {
  REACTION_EMOJIS.forEach((emoji) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'reaction-btn';
    btn.textContent = emoji;
    btn.setAttribute('aria-label', `React with ${emoji}`);
    btn.addEventListener('click', () => state.socket?.emit('reaction', { emoji }));
    reactionBar.appendChild(btn);
  });
}

function showFloatingReaction({ emoji, senderName }) {
  if (reactionLayer.children.length >= 24) return;
  const el = document.createElement('div');
  el.className = 'floating-reaction';
  el.style.left = `${8 + Math.random() * 78}%`;
  el.style.setProperty('--drift', `${Math.round((Math.random() - 0.5) * 80)}px`);
  const icon = document.createElement('span');
  icon.textContent = emoji;
  const who = document.createElement('small');
  who.textContent = senderName || '';
  el.append(icon, who);
  const remove = () => el.remove();
  el.addEventListener('animationend', remove);
  setTimeout(remove, 3200); // fallback when animations are disabled
  reactionLayer.appendChild(el);
}

function ensureAudioContext() {
  if (!state.audioCtx) {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (Ctx) state.audioCtx = new Ctx();
  }
  if (state.audioCtx && state.audioCtx.state === 'suspended') {
    state.audioCtx.resume().catch(() => {});
  }
  return state.audioCtx;
}

/**
 * Route the host's <video> element audio into two branches:
 * 1) remoteAudioDest (always full 100% stereo volume sent to WebRTC viewers)
 * 2) hostLocalGain -> speakers (controlled independently by the host's volume slider)
 */
function ensureHostAudioGraph() {
  const ctx = ensureAudioContext();
  if (!ctx) return null;

  if (!state.mediaSourceNode) {
    state.mediaSourceNode = ctx.createMediaElementSource(movieVideo);
    state.hostLocalGain = ctx.createGain();
    state.remoteAudioDest = ctx.createMediaStreamDestination();
    state.hostAudioAnalyser = ctx.createAnalyser();
    state.hostAudioAnalyser.fftSize = 256;

    state.mediaSourceNode.connect(state.hostLocalGain);
    state.hostLocalGain.connect(ctx.destination);

    state.mediaSourceNode.connect(state.hostAudioAnalyser);
    state.mediaSourceNode.connect(state.remoteAudioDest);
  }

  applyEffectiveMovieVolume();
  return state.remoteAudioDest;
}

function someoneIsSpeaking() {
  for (const p of state.participants.values()) {
    if (p.speaking) return true;
  }
  return false;
}

function applyEffectiveMovieVolume() {
  const base = state.movieMuted ? 0 : state.movieVolume;
  const duckFactor = state.autoDuck && someoneIsSpeaking() ? 0.45 : 1;
  const effective = Math.max(0, Math.min(1, base * duckFactor));

  if (isHost() && state.hostLocalGain && state.audioCtx) {
    const targetGain = state.sourceMode === 'tab' ? 0 : effective;
    state.hostLocalGain.gain.setTargetAtTime(targetGain, state.audioCtx.currentTime, 0.08);
  } else {
    movieVideo.volume = effective;
    movieVideo.muted = effective === 0 && state.movieMuted;
  }

  movieMuteBtn.textContent = state.movieMuted || state.movieVolume === 0 ? 'Muted' : 'Movie';
}

function applyVoiceVolume() {
  const audioEls = remoteVoiceContainer.querySelectorAll('audio');
  audioEls.forEach((el) => {
    el.volume = state.voiceVolume;
  });
}

function tuneStreamSdp(sdp, maxBitrateBps = state.streamMaxBitrate) {
  if (!sdp) return sdp;
  const maxKbps = Math.max(1000, Math.round(maxBitrateBps / 1000));
  const startKbps = Math.min(maxKbps, Math.max(2500, Math.round(maxKbps * 0.6)));

  let tuned = sdp.replace(/a=fmtp:111 ([^\r\n]+)/g, (_match, params) => {
    let updated = params;
    if (!updated.includes('stereo=')) updated += ';stereo=1';
    if (!updated.includes('sprop-stereo=')) updated += ';sprop-stereo=1';
    if (!updated.includes('maxaveragebitrate=')) updated += ';maxaveragebitrate=160000';
    return `a=fmtp:111 ${updated}`;
  });

  // Set video section bandwidth cap and start bitrate hint so 1080p starts sharp
  tuned = tuned.replace(
    /(m=video [^\r\n]+\r\n(?:c=[^\r\n]+\r\n)?)/,
    `$1b=AS:${maxKbps}\r\n`
  );
  tuned = tuned.replace(
    /(a=fmtp:\d+ [^\r\n]*level-asymmetry-allowed=1[^\r\n]*)/g,
    `$1;x-google-start-bitrate=${startKbps};x-google-min-bitrate=1500;x-google-max-bitrate=${maxKbps}`
  );
  return tuned;
}

async function fetchIceServers() {
  try {
    const res = await fetch('./api/ice-config');
    if (res.ok) {
      const data = await res.json();
      if (Array.isArray(data.iceServers) && data.iceServers.length > 0) {
        state.iceServers = [...data.iceServers, ...getIceServers()];
      }
    }
  } catch {
    // Fallback to default STUN already in state
  }
}

/* ==================== UI Rendering ==================== */

function renderParticipants() {
  participantsBar.innerHTML = '';
  const list = Array.from(state.participants.values());

  list.forEach((p) => {
    const chip = document.createElement('div');
    chip.className = `participant-chip${p.speaking ? ' speaking' : ''}`;

    const avatar = document.createElement('span');
    avatar.className = 'avatar-circle';
    avatar.textContent = (p.name || '?').trim().charAt(0).toUpperCase();
    chip.appendChild(avatar);

    const dot = document.createElement('span');
    dot.className = `mic-dot${p.micEnabled ? ' on' : ''}`;
    chip.appendChild(dot);

    const nameSpan = document.createElement('span');
    nameSpan.textContent = p.id === state.selfId ? `${p.name} (You)` : p.name;
    chip.appendChild(nameSpan);

    if (p.id === state.hostId) {
      const hostTag = document.createElement('span');
      hostTag.className = 'host-tag';
      hostTag.textContent = 'Host';
      chip.appendChild(hostTag);
    } else if (isHost() && state.socket?.mode === 'socketio') {
      const passBtn = document.createElement('button');
      passBtn.type = 'button';
      passBtn.className = 'pass-host-btn';
      passBtn.textContent = 'Make Host';
      passBtn.title = `Pass host controls to ${p.name}`;
      passBtn.addEventListener('click', () => {
        state.socket?.emit('transfer-host', { targetId: p.id });
      });
      chip.appendChild(passBtn);
    }

    participantsBar.appendChild(chip);
  });

  applyEffectiveMovieVolume();
}

function updateRoleUI() {
  const host = isHost();
  roleBadge.textContent = host ? 'Host' : 'Viewer';
  roleBadge.classList.toggle('is-host', host);
  hostControlsBar.hidden = !host;
  claimHostBtn.hidden = host || state.socket?.mode !== 'mqtt' || state.streamActive;

  playPauseBtn.disabled = !host || state.sourceMode === 'tab';
  back10Btn.disabled = !host || state.sourceMode !== 'file';
  fwd10Btn.disabled = !host || state.sourceMode !== 'file';
  seekSlider.disabled = !host || state.sourceMode !== 'file';

  if (host) {
    waitingTitle.textContent = 'Ready to Stream';
    waitingSubtitle.textContent =
      'Click "Stream Video File" (MP4/WebM) or "Share Screen / Tab (Audio)" above to start watching together.';
  } else {
    waitingTitle.textContent = 'Waiting for Host';
    waitingSubtitle.textContent =
      "The host hasn't started the movie yet. If you have the movie file, click \"Take Host\" at the top.";
  }

  updateWaitingVisibility();
}

function updateWaitingVisibility() {
  const hasVideo = isHost() ? state.streamActive : Boolean(state.viewerRemoteStream && state.streamActive);
  waitingOverlay.hidden = hasVideo;

  // Host is streaming but our video track hasn't arrived yet: say so instead of "Waiting for Host"
  const connecting = !isHost() && state.streamActive && !state.viewerRemoteStream;
  waitingOverlay.classList.toggle('is-connecting', connecting);
  let spinner = waitingOverlay.querySelector('.overlay-spinner');
  if (connecting) {
    waitingTitle.textContent = 'Connecting to the stream...';
    waitingSubtitle.textContent = 'The host is streaming. Hang tight while your video connects.';
    if (!spinner) {
      spinner = document.createElement('div');
      spinner.className = 'overlay-spinner';
      waitingTitle.parentElement.prepend(spinner);
    }
  } else if (spinner) {
    spinner.remove();
  }
}

function appendChatMessage(msg) {
  const item = document.createElement('div');
  if (msg.system) {
    item.className = 'chat-msg system';
    item.textContent = msg.text;
  } else {
    const isSelf = msg.senderId === state.selfId;
    item.className = `chat-msg${isSelf ? ' self' : ''}`;

    const meta = document.createElement('div');
    meta.className = 'chat-meta';

    const sender = document.createElement('span');
    sender.className = 'chat-sender';
    sender.textContent = isSelf ? `${msg.senderName} (You)` : msg.senderName;

    const time = document.createElement('span');
    const date = new Date(msg.timestamp || Date.now());
    time.textContent = date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

    meta.appendChild(sender);
    meta.appendChild(time);

    const body = document.createElement('div');
    body.textContent = msg.text;

    item.appendChild(meta);
    item.appendChild(body);
  }

  chatMessages.appendChild(item);
  chatMessages.scrollTop = chatMessages.scrollHeight;

  if (document.hidden && !msg.system && msg.senderId !== state.selfId) {
    hiddenUnread += 1;
    updateDocTitle();
  }

  if (!state.chatOpen && !msg.system && msg.senderId !== state.selfId) {
    state.unreadCount += 1;
    unreadBadge.textContent = String(state.unreadCount);
    unreadBadge.hidden = false;
    showChatToast(msg.senderName, msg.text);
  }
}

function showChatToast(sender, text) {
  const toast = document.createElement('div');
  toast.className = 'chat-toast';
  const strong = document.createElement('strong');
  strong.textContent = `${sender}: `;
  const span = document.createElement('span');
  span.textContent = text;
  toast.appendChild(strong);
  toast.appendChild(span);

  chatToastContainer.appendChild(toast);
  setTimeout(() => {
    toast.remove();
  }, 4500);
}

function setChatOpen(open) {
  state.chatOpen = open;
  playerStage.classList.toggle('chat-hidden', !open);
  if (open) {
    state.unreadCount = 0;
    unreadBadge.hidden = true;
    chatMessages.scrollTop = chatMessages.scrollHeight;
  }
}

/* ==================== Mic / Voice WebRTC ==================== */

async function startLocalMic() {
  if (state.localMicStream) return state.localMicStream;
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    },
    video: false,
  });
  state.localMicStream = stream;
  startMicSpeakingDetector(stream);
  return stream;
}

function startMicSpeakingDetector(stream) {
  const ctx = ensureAudioContext();
  if (!ctx || state.micCheckTimer) return;
  try {
    const src = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 256;
    src.connect(analyser);
    const buf = new Uint8Array(analyser.frequencyBinCount);

    state.micCheckTimer = setInterval(() => {
      if (!state.micEnabled) {
        if (state.localSpeaking) {
          state.localSpeaking = false;
          updateSelfSpeaking(false);
        }
        return;
      }
      analyser.getByteFrequencyData(buf);
      let sum = 0;
      for (let i = 0; i < buf.length; i += 1) sum += buf[i];
      const avg = sum / buf.length;
      const speakingNow = avg > 14;
      if (speakingNow !== state.localSpeaking) {
        state.localSpeaking = speakingNow;
        updateSelfSpeaking(speakingNow);
      }
    }, 150);
  } catch {
    // Speaking indicator is optional
  }
}

function updateSelfSpeaking(speaking) {
  const me = state.participants.get(state.selfId);
  if (me) {
    me.speaking = speaking;
    renderParticipants();
  }
  state.socket?.emit('speaking-state', { speaking });
}

function updateMicButtonUI() {
  micToggleBtn.textContent = state.micEnabled ? 'Mic: On' : 'Mic: Off';
  micToggleBtn.classList.toggle('mic-on', state.micEnabled);
  micToggleBtn.classList.toggle('mic-off', !state.micEnabled);
  micToggleBtn.setAttribute('aria-pressed', String(state.micEnabled));
}

async function setMicEnabled(enable) {
  if (enable) {
    try {
      const stream = await startLocalMic();
      stream.getAudioTracks().forEach((track) => {
        track.enabled = true;
      });
      state.micEnabled = true;

      // Attach mic track to all existing voice peers if not attached yet
      for (const peerId of state.voicePeers.keys()) {
        attachMicToVoicePeer(peerId);
      }
    } catch (err) {
      state.micEnabled = false;
      showWarning('Microphone access was blocked or no microphone was found. Check browser mic permissions.');
      showToast('Mic unavailable. Check browser permissions.', 'warn');
    }
  } else {
    state.micEnabled = false;
    if (state.localMicStream) {
      state.localMicStream.getAudioTracks().forEach((track) => {
        track.enabled = false;
      });
    }
    if (state.localSpeaking) {
      state.localSpeaking = false;
      updateSelfSpeaking(false);
    }
  }

  const me = state.participants.get(state.selfId);
  if (me) {
    me.micEnabled = state.micEnabled;
    renderParticipants();
  }
  updateMicButtonUI();
  state.socket?.emit('mic-state', { micEnabled: state.micEnabled });
}

function getOrCreateVoicePeer(peerId) {
  let entry = state.voicePeers.get(peerId);
  if (entry) return entry;

  const pc = new RTCPeerConnection({ iceServers: state.iceServers });
  entry = {
    pc,
    makingOffer: false,
    ignoreOffer: false,
    isSettingRemoteAnswerPending: false,
    pendingCandidates: [],
    audioEl: null,
  };
  state.voicePeers.set(peerId, entry);

  if (state.localMicStream) {
    state.localMicStream.getAudioTracks().forEach((track) => {
      pc.addTrack(track, state.localMicStream);
    });
  }

  pc.onnegotiationneeded = async () => {
    try {
      entry.makingOffer = true;
      await pc.setLocalDescription();
      state.socket?.emit('webrtc-signal', {
        targetId: peerId,
        channel: 'voice',
        data: { description: pc.localDescription },
      });
    } catch (err) {
      console.warn('Voice negotiation error:', err);
    } finally {
      entry.makingOffer = false;
    }
  };

  pc.onicecandidate = ({ candidate }) => {
    if (candidate) {
      state.socket?.emit('webrtc-signal', {
        targetId: peerId,
        channel: 'voice',
        data: { candidate },
      });
    }
  };

  pc.ontrack = ({ track, streams }) => {
    let audioEl = entry.audioEl;
    if (!audioEl) {
      audioEl = document.createElement('audio');
      audioEl.autoplay = true;
      audioEl.playsInline = true;
      audioEl.volume = state.voiceVolume;
      remoteVoiceContainer.appendChild(audioEl);
      entry.audioEl = audioEl;
    }
    audioEl.srcObject = streams[0] || new MediaStream([track]);
    audioEl.play().catch(() => {});
  };

  pc.onconnectionstatechange = () => {
    if (pc.connectionState === 'failed') {
      pc.restartIce?.();
    }
  };

  return entry;
}

function attachMicToVoicePeer(peerId) {
  const entry = state.voicePeers.get(peerId);
  if (!entry || !state.localMicStream) return;
  const track = state.localMicStream.getAudioTracks()[0];
  if (!track) return;

  const existingSender = entry.pc.getSenders().find((s) => s.track?.kind === 'audio');
  if (existingSender) {
    existingSender.replaceTrack(track).catch(() => {});
  } else {
    entry.pc.addTrack(track, state.localMicStream);
  }
}

function closeVoicePeer(peerId) {
  const entry = state.voicePeers.get(peerId);
  if (!entry) return;
  entry.pc.close();
  if (entry.audioEl) entry.audioEl.remove();
  state.voicePeers.delete(peerId);
}

/* ==================== Movie Stream WebRTC (Host -> Viewers) ==================== */

function getOrCreateStreamPeer(peerId) {
  let entry = state.streamPeers.get(peerId);
  if (entry) return entry;

  const pc = new RTCPeerConnection({ iceServers: state.iceServers });
  entry = {
    pc,
    makingOffer: false,
    ignoreOffer: false,
    isSettingRemoteAnswerPending: false,
    pendingCandidates: [],
  };
  state.streamPeers.set(peerId, entry);

  pc.onnegotiationneeded = async () => {
    try {
      entry.makingOffer = true;
      const offer = await pc.createOffer();
      offer.sdp = tuneStreamSdp(offer.sdp);
      await pc.setLocalDescription(offer);
      state.socket?.emit('webrtc-signal', {
        targetId: peerId,
        channel: 'stream',
        data: { description: pc.localDescription },
      });
    } catch (err) {
      console.warn('Stream negotiation error:', err);
    } finally {
      entry.makingOffer = false;
    }
  };

  pc.onicecandidate = ({ candidate }) => {
    if (candidate) {
      state.socket?.emit('webrtc-signal', {
        targetId: peerId,
        channel: 'stream',
        data: { candidate },
      });
    }
  };

  pc.ontrack = ({ track, streams }) => {
    if (isHost()) return;
    if (!state.viewerRemoteStream) {
      state.viewerRemoteStream = new MediaStream();
    }
    const existing = state.viewerRemoteStream.getTracks().find((t) => t.kind === track.kind);
    if (existing) state.viewerRemoteStream.removeTrack(existing);
    state.viewerRemoteStream.addTrack(track);

    if (movieVideo.srcObject !== state.viewerRemoteStream) {
      movieVideo.srcObject = state.viewerRemoteStream;
    }
    movieVideo.muted = false;
    applyEffectiveMovieVolume();
    state.streamActive = true;
    updateWaitingVisibility();

    ensureViewerPlayback();
  };

  pc.onconnectionstatechange = () => {
    if (pc.connectionState === 'failed') {
      pc.restartIce?.();
    }
  };

  return entry;
}

async function ensureViewerPlayback() {
  try {
    ensureAudioContext();
    movieVideo.muted = false;
    applyEffectiveMovieVolume();
    await movieVideo.play();
    soundUnlockOverlay.hidden = true;
  } catch {
    soundUnlockOverlay.hidden = false;
  }
}

function applyVideoSenderParameters(sender) {
  if (!sender?.getParameters || !sender?.setParameters) return;
  try {
    const params = sender.getParameters();
    if (!params.encodings || params.encodings.length === 0) {
      params.encodings = [{}];
    }
    params.degradationPreference = 'maintain-resolution';
    params.encodings[0].maxBitrate = state.streamMaxBitrate;
    params.encodings[0].scaleResolutionDownBy = 1;
    params.encodings[0].networkPriority = 'high';
    sender.setParameters(params).catch(() => {});
  } catch {
    // Ignore unsupported parameter fields
  }
}

function applyStreamSenderQuality() {
  for (const entry of state.streamPeers.values()) {
    entry.pc.getSenders().forEach((sender) => {
      if (sender.track?.kind === 'video') {
        applyVideoSenderParameters(sender);
      }
    });
  }
}

function attachHostStreamToPeer(peerId) {
  if (!isHost() || !state.hostStream) return;
  const entry = getOrCreateStreamPeer(peerId);
  const senders = entry.pc.getSenders();

  state.hostStream.getTracks().forEach((track) => {
    const existingSender = senders.find((s) => s.track?.kind === track.kind);
    if (existingSender) {
      existingSender.replaceTrack(track).then(() => {
        if (track.kind === 'video') applyVideoSenderParameters(existingSender);
      }).catch(() => {});
    } else {
      const sender = entry.pc.addTrack(track, state.hostStream);
      if (track.kind === 'video') {
        applyVideoSenderParameters(sender);
      }
    }
  });
}

function broadcastHostStreamToAllViewers() {
  for (const participant of state.participants.values()) {
    if (participant.id !== state.selfId) {
      attachHostStreamToPeer(participant.id);
    }
  }
}

function closeStreamPeer(peerId) {
  const entry = state.streamPeers.get(peerId);
  if (!entry) return;
  entry.pc.close();
  state.streamPeers.delete(peerId);
}

function closeAllStreamPeers() {
  for (const peerId of Array.from(state.streamPeers.keys())) {
    closeStreamPeer(peerId);
  }
}

async function handleWebRtcSignal({ fromId, channel, data }) {
  if (!data) return;
  const isVoice = channel === 'voice';
  const entry = isVoice ? getOrCreateVoicePeer(fromId) : getOrCreateStreamPeer(fromId);
  const { pc } = entry;
  const polite = isVoice ? state.selfId < fromId : !isHost();

  try {
    if (data.description) {
      const description = data.description;
      const readyForOffer =
        !entry.makingOffer &&
        (pc.signalingState === 'stable' || entry.isSettingRemoteAnswerPending);
      const offerCollision = description.type === 'offer' && !readyForOffer;
      entry.ignoreOffer = !polite && offerCollision;
      if (entry.ignoreOffer) return;

      entry.isSettingRemoteAnswerPending = description.type === 'answer';
      await pc.setRemoteDescription(description);
      entry.isSettingRemoteAnswerPending = false;

      // Flush any queued ICE candidates
      while (entry.pendingCandidates.length > 0) {
        const queued = entry.pendingCandidates.shift();
        await pc.addIceCandidate(queued).catch(() => {});
      }

      if (description.type === 'offer') {
        const answer = await pc.createAnswer();
        if (!isVoice) answer.sdp = tuneStreamSdp(answer.sdp);
        await pc.setLocalDescription(answer);
        state.socket?.emit('webrtc-signal', {
          targetId: fromId,
          channel,
          data: { description: pc.localDescription },
        });
      }
    } else if (data.candidate) {
      if (entry.ignoreOffer) return;
      if (!pc.remoteDescription) {
        entry.pendingCandidates.push(data.candidate);
      } else {
        await pc.addIceCandidate(data.candidate).catch(() => {});
      }
    }
  } catch (err) {
    console.warn(`WebRTC ${channel} signal error:`, err);
  }
}

/* ==================== Host Media Loading & Tab Share ==================== */

function stopHostStream({ notify = true } = {}) {
  if (state.syncTimer) {
    clearInterval(state.syncTimer);
    state.syncTimer = null;
  }
  if (state.silentCheckTimer) {
    clearTimeout(state.silentCheckTimer);
    state.silentCheckTimer = null;
  }

  if (state.hostDisplayStream) {
    state.hostDisplayStream.getTracks().forEach((t) => t.stop());
    state.hostDisplayStream = null;
  }
  if (state.hostStream) {
    // Only stop video capture tracks, not remoteAudioDest track which stays reusable
    state.hostStream.getVideoTracks().forEach((t) => t.stop());
    state.hostStream = null;
  }
  if (state.hostFileUrl) {
    URL.revokeObjectURL(state.hostFileUrl);
    state.hostFileUrl = null;
  }

  movieVideo.pause();
  movieVideo.removeAttribute('src');
  movieVideo.srcObject = null;
  movieVideo.load();

  state.sourceMode = 'none';
  state.movieTitle = '';
  state.streamActive = false;
  stopStreamBtn.hidden = true;
  nowPlayingLabel.textContent = 'No video loaded';
  currentTimeLabel.textContent = '00:00';
  durationLabel.textContent = '00:00';
  seekSlider.value = '0';
  playPauseBtn.textContent = 'Play';

  closeAllStreamPeers();
  updateRoleUI();

  if (notify && isHost()) {
    state.socket?.emit('stream-status', { active: false });
  }
}

async function startHostMovieFile(file) {
  if (!isHost() || !file) return;
  stopHostStream({ notify: false });
  hideWarning();

  const lowerName = file.name.toLowerCase();
  if (lowerName.endsWith('.mkv') || lowerName.endsWith('.avi')) {
    showWarning(
      `Loaded "${file.name}". Note: .mkv/.avi files with AC3/DTS audio often play without sound in browsers. If there's no sound, use an .mp4 (H.264 + AAC) or .webm file, or use "Share Browser Tab".`
    );
  }

  const dest = ensureHostAudioGraph();
  state.hostFileUrl = URL.createObjectURL(file);
  state.sourceMode = 'file';
  state.movieTitle = file.name;
  state.streamActive = true;

  movieVideo.srcObject = null;
  movieVideo.src = state.hostFileUrl;
  movieVideo.muted = false;
  movieVideo.volume = 1;

  nowPlayingLabel.textContent = file.name;
  stopStreamBtn.hidden = false;
  streamInfoText.textContent = `Streaming file: ${file.name}`;
  updateRoleUI();

  await new Promise((resolve, reject) => {
    const onReady = () => {
      cleanup();
      resolve();
    };
    const onError = () => {
      cleanup();
      reject(new Error('Unsupported video format'));
    };
    const cleanup = () => {
      movieVideo.removeEventListener('canplay', onReady);
      movieVideo.removeEventListener('error', onError);
    };
    movieVideo.addEventListener('canplay', onReady);
    movieVideo.addEventListener('error', onError);
  }).catch(() => {
    showWarning('This video format could not be decoded by your browser. Try .mp4 (H.264/AAC) or Share Browser Tab.');
    stopHostStream({ notify: true });
    return;
  });

  if (state.sourceMode !== 'file') return;

  const captureFn = movieVideo.captureStream || movieVideo.mozCaptureStream;
  if (!captureFn) {
    showWarning('Your browser does not support video captureStream(). Please use Chrome, Edge, or Firefox.');
    return;
  }

  const captured = captureFn.call(movieVideo);
  const videoTrack = captured.getVideoTracks()[0];
  const audioTrack = dest ? dest.stream.getAudioTracks()[0] : captured.getAudioTracks()[0];

  if (videoTrack && 'contentHint' in videoTrack) videoTrack.contentHint = 'motion';
  if (audioTrack && 'contentHint' in audioTrack) audioTrack.contentHint = 'music';

  const tracks = [];
  if (videoTrack) tracks.push(videoTrack);
  if (audioTrack) tracks.push(audioTrack);
  state.hostStream = new MediaStream(tracks);

  durationLabel.textContent = formatTime(movieVideo.duration);
  seekSlider.max = String(movieVideo.duration || 100);

  await movieVideo.play().catch(() => {});
  playPauseBtn.textContent = movieVideo.paused ? 'Play' : 'Pause';

  broadcastHostStreamToAllViewers();
  emitPlaybackSync(true);

  state.syncTimer = setInterval(() => {
    if (isHost() && state.sourceMode === 'file') {
      emitPlaybackSync(false);
    }
  }, 1000);

  // Verify the file actually produces audible sound
  state.silentCheckTimer = setTimeout(() => {
    if (!state.hostAudioAnalyser || movieVideo.paused || state.sourceMode !== 'file') return;
    const data = new Uint8Array(state.hostAudioAnalyser.frequencyBinCount);
    state.hostAudioAnalyser.getByteFrequencyData(data);
    const total = data.reduce((acc, v) => acc + v, 0);
    if (total === 0 && movieVideo.currentTime > 1.5) {
      showWarning(
        'No audio signal detected (common with DDP 5.1 / AC3 / DTS inside .mkv). Either play this file in VLC and use "Share Tab / Screen (with Audio)" -> Entire Screen -> "Also share system audio", or convert the audio track to AAC (.mp4).'
      );
    }
  }, 3000);
}

async function startHostTabShare() {
  if (!isHost()) return;
  try {
    const displayStream = await navigator.mediaDevices.getDisplayMedia({
      video: {
        frameRate: { ideal: 30, max: 60 },
        width: { ideal: 1920 },
        height: { ideal: 1080 },
      },
      audio: {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
        channelCount: 2,
      },
    });

    stopHostStream({ notify: false });
    hideWarning();

    state.hostDisplayStream = displayStream;
    state.hostStream = displayStream;
    state.sourceMode = 'tab';
    state.movieTitle = 'Shared Tab / Screen';
    state.streamActive = true;

    const audioTracks = displayStream.getAudioTracks();
    if (audioTracks[0] && 'contentHint' in audioTracks[0]) {
      audioTracks[0].contentHint = 'music';
    }
    if (audioTracks.length === 0) {
      showWarning(
        'No audio was shared! Stop and re-share while making sure "Share tab audio" (or "Also share system audio" on Entire Screen) is checked in the popup.'
      );
    }

    // Preview video-only locally so the host doesn't hear double audio
    const videoTracks = displayStream.getVideoTracks();
    if (videoTracks[0] && 'contentHint' in videoTracks[0]) {
      videoTracks[0].contentHint = 'motion';
    }
    movieVideo.src = '';
    movieVideo.srcObject = new MediaStream(videoTracks);
    movieVideo.muted = true;
    await movieVideo.play().catch(() => {});

    if (videoTracks[0]) {
      videoTracks[0].addEventListener('ended', () => {
        stopHostStream({ notify: true });
      });
    }

    nowPlayingLabel.textContent = 'Live Tab / Screen Share';
    stopStreamBtn.hidden = false;
    streamInfoText.textContent = 'Streaming shared tab/screen live to friends';
    updateRoleUI();

    broadcastHostStreamToAllViewers();
    state.socket?.emit('stream-status', {
      active: true,
      mediaState: {
        title: 'Live Tab / Screen Share',
        currentTime: 0,
        duration: 0,
        paused: false,
        sourceMode: 'tab',
      },
    });
  } catch {
    // User cancelled screen picker
  }
}

function emitPlaybackSync(includeStreamStatus) {
  if (!isHost()) return;
  const mediaState = {
    title: state.movieTitle,
    currentTime: movieVideo.currentTime || 0,
    duration: Number.isFinite(movieVideo.duration) ? movieVideo.duration : 0,
    paused: movieVideo.paused,
    sourceMode: state.sourceMode,
  };
  if (includeStreamStatus) {
    state.socket?.emit('stream-status', { active: true, mediaState });
  } else {
    state.socket?.emit('playback-sync', mediaState);
  }
}

/* ==================== Socket & Room Lifecycle ==================== */

async function joinParty(e) {
  e.preventDefault();
  lobbyError.hidden = true;

  const name = nameInput.value.trim();
  const roomId = parseRoomInput(roomInput.value);
  if (!name || !roomId) {
    lobbyError.textContent = 'Please enter both your name and a room code.';
    lobbyError.hidden = false;
    return;
  }

  setJoining(true, 'Joining...');

  // User gesture unlock for Web Audio
  ensureAudioContext();

  let socket;
  try {
    socket = await createAutoTransport();
    if (socket.mode === 'socketio') {
      await fetchIceServers();
    }
  } catch (err) {
    setJoining(false);
    lobbyError.textContent = err?.message || 'Failed to initialize watch party connection.';
    lobbyError.hidden = false;
    return;
  }

  state.socket = socket;
  roomInput.value = roomId;

  // Never leave the button spinning forever if the room server never answers
  let timedOut = false;
  const joinWatchdog = setTimeout(() => {
    timedOut = true;
    setJoining(false);
    lobbyError.textContent = 'Joining is taking too long. Check your connection and try again.';
    lobbyError.hidden = false;
    socket.disconnect();
    state.socket = null;
  }, 30000);

  socket.on('status', (text) => {
    if (joinBtn.disabled) setJoining(true, text);
  });
  socket.on('connection-state', applyConnectionState);
  socket.on('disconnect', () => applyConnectionState('reconnecting')); // Socket.IO mode
  socket.on('reaction', showFloatingReaction);

  socket.on('connect', () => {
    socket.emit(
      'join-room',
      {
        roomId,
        name,
        micEnabled: joinMicCheckbox.checked,
      },
      async (res) => {
        if (timedOut) return;
        clearTimeout(joinWatchdog);
        setJoining(false);

        if (!res || !res.ok) {
          lobbyError.textContent = res?.error || 'Could not join room.';
          lobbyError.hidden = false;
          socket.disconnect();
          state.socket = null;
          return;
        }

        savePrefs();
        applyConnectionState('online');
        acquireWakeLock();

        state.roomId = res.roomId;
        state.selfId = res.selfId;
        state.hostId = res.hostId;
        state.streamActive = Boolean(res.streamActive);
        state.remoteMediaState = res.mediaState || state.remoteMediaState;

        state.participants.clear();
        res.participants.forEach((p) => state.participants.set(p.id, p));

        // Update URL with room code for easy sharing
        const url = new URL(window.location.href);
        url.searchParams.set('room', res.roomId);
        window.history.replaceState({}, '', url);

        roomCodeLabel.textContent = res.roomId;
        lobbyView.hidden = true;
        partyView.hidden = false;
        hiddenUnread = 0;
        updateDocTitle();

        chatMessages.innerHTML = '';
        (res.chatHistory || []).forEach(appendChatMessage);

        renderParticipants();
        updateRoleUI();

        // Setup Mic if requested
        await setMicEnabled(joinMicCheckbox.checked);

        // Initiate voice WebRTC connections to existing participants
        for (const p of res.participants) {
          if (p.id !== state.selfId) {
            getOrCreateVoicePeer(p.id);
          }
        }

        if (!isHost() && res.mediaState?.title) {
          applyViewerMediaState(res.mediaState);
        }
      }
    );
  });

  socket.on('participant-joined', ({ participant, systemMessage }) => {
    if (!participant) return;
    state.participants.set(participant.id, participant);
    renderParticipants();
    if (systemMessage) appendChatMessage(systemMessage);

    getOrCreateVoicePeer(participant.id);

    // If we are host and actively streaming, immediately stream to newcomer
    if (isHost() && state.streamActive && state.hostStream) {
      attachHostStreamToPeer(participant.id);
      emitPlaybackSync(true);
    }
  });

  socket.on('participant-left', ({ participantId, hostId, hostChanged, participants, systemMessage }) => {
    closeVoicePeer(participantId);
    closeStreamPeer(participantId);

    state.participants.clear();
    (participants || []).forEach((p) => state.participants.set(p.id, p));
    state.hostId = hostId;

    if (hostChanged) {
      state.streamActive = false;
      state.viewerRemoteStream = null;
      movieVideo.srcObject = null;
      nowPlayingLabel.textContent = 'No video loaded';
      updateRoleUI();
    }

    renderParticipants();
    if (systemMessage) appendChatMessage(systemMessage);
  });

  socket.on('host-changed', ({ hostId, participants, systemMessage }) => {
    const wasHost = isHost();
    if (wasHost) {
      stopHostStream({ notify: false });
    } else {
      closeAllStreamPeers();
      state.viewerRemoteStream = null;
      movieVideo.srcObject = null;
    }

    state.hostId = hostId;
    state.streamActive = false;
    state.participants.clear();
    (participants || []).forEach((p) => state.participants.set(p.id, p));
    renderParticipants();
    updateRoleUI();
    if (systemMessage) appendChatMessage(systemMessage);
  });

  socket.on('participant-mic-updated', ({ participantId, micEnabled }) => {
    const p = state.participants.get(participantId);
    if (p) {
      p.micEnabled = micEnabled;
      if (!micEnabled) p.speaking = false;
      renderParticipants();
    }
  });

  socket.on('participant-speaking', ({ participantId, speaking }) => {
    const p = state.participants.get(participantId);
    if (p) {
      p.speaking = speaking;
      renderParticipants();
    }
  });

  socket.on('webrtc-signal', handleWebRtcSignal);

  socket.on('stream-status-updated', ({ active, mediaState }) => {
    if (isHost()) return;
    state.streamActive = Boolean(active);
    if (!state.streamActive) {
      state.viewerRemoteStream = null;
      movieVideo.srcObject = null;
      soundUnlockOverlay.hidden = true;
      nowPlayingLabel.textContent = 'No video loaded';
      currentTimeLabel.textContent = '00:00';
      durationLabel.textContent = '00:00';
      seekSlider.value = '0';
    } else if (mediaState) {
      applyViewerMediaState(mediaState);
    }
    updateWaitingVisibility();
  });

  socket.on('playback-sync-updated', (mediaState) => {
    if (isHost() || !mediaState) return;
    applyViewerMediaState(mediaState);
  });

  socket.on('chat-message', (msg) => {
    appendChatMessage(msg);
  });

  socket.on('room-closed', ({ message } = {}) => {
    leaveParty();
    lobbyError.textContent = message || 'The host ended the watch party.';
    lobbyError.hidden = false;
  });
}

function applyViewerMediaState(mediaState) {
  state.remoteMediaState = mediaState;
  nowPlayingLabel.textContent = mediaState.title || 'Live Stream';
  if (mediaState.sourceMode === 'file' && mediaState.duration > 0) {
    currentTimeLabel.textContent = formatTime(mediaState.currentTime);
    durationLabel.textContent = formatTime(mediaState.duration);
    seekSlider.max = String(mediaState.duration);
    seekSlider.value = String(mediaState.currentTime);
    playPauseBtn.textContent = mediaState.paused ? 'Paused' : 'Playing';
  } else {
    currentTimeLabel.textContent = 'LIVE';
    durationLabel.textContent = 'LIVE';
    playPauseBtn.textContent = 'Live';
  }
}

function leaveParty() {
  stopHostStream({ notify: false });
  if (state.micCheckTimer) {
    clearInterval(state.micCheckTimer);
    state.micCheckTimer = null;
  }
  if (state.localMicStream) {
    state.localMicStream.getTracks().forEach((t) => t.stop());
    state.localMicStream = null;
  }
  for (const peerId of Array.from(state.voicePeers.keys())) {
    closeVoicePeer(peerId);
  }
  closeAllStreamPeers();
  state.socket?.disconnect();
  state.socket = null;
  state.participants.clear();
  state.viewerRemoteStream = null;
  state.micEnabled = false;

  partyView.hidden = true;
  lobbyView.hidden = false;
  releaseWakeLock();
  applyConnectionState(null);
  reactionLayer.innerHTML = '';
  hiddenUnread = 0;
  updateDocTitle();
  if (document.fullscreenElement) {
    document.exitFullscreen().catch(() => {});
  }
}

/* ==================== Event Listeners ==================== */

generateRoomBtn.addEventListener('click', () => {
  roomInput.value = generateRoomCode();
});

joinForm.addEventListener('submit', joinParty);

const canNativeShare = typeof navigator.share === 'function' && window.matchMedia('(pointer: coarse)').matches;
if (canNativeShare) copyInviteBtn.textContent = 'Share Invite';

copyInviteBtn.addEventListener('click', async () => {
  const url = new URL(window.location.href);
  url.search = '';
  url.hash = '';
  url.searchParams.set('room', state.roomId);
  const inviteUrl = url.toString();

  if (canNativeShare) {
    try {
      await navigator.share({
        title: 'Movie Gang watch party',
        text: `Join my watch party (room ${state.roomId})`,
        url: inviteUrl,
      });
      return;
    } catch (err) {
      if (err?.name === 'AbortError') return; // user closed the share sheet
      // Otherwise fall through to copying the link
    }
  }

  try {
    await navigator.clipboard.writeText(inviteUrl);
    showToast('Invite link copied. Send it to your friends!', 'success');
  } catch {
    window.prompt('Copy this invite link:', inviteUrl);
  }
});

leaveBtn.addEventListener('click', () => {
  const othersPresent = state.participants.size > 1;
  if (
    isHost() &&
    state.streamActive &&
    othersPresent &&
    !window.confirm('You are streaming. Leaving will stop the movie for everyone. Leave anyway?')
  ) {
    return;
  }
  leaveParty();
});
claimHostBtn.addEventListener('click', () => {
  state.socket?.emit('claim-host');
});
dismissWarningBtn.addEventListener('click', hideWarning);

pickFileBtn.addEventListener('click', () => movieFileInput.click());
movieFileInput.addEventListener('change', (e) => {
  const file = e.target.files?.[0];
  if (file) startHostMovieFile(file);
  movieFileInput.value = '';
});

shareTabBtn.addEventListener('click', startHostTabShare);
qualitySelect.addEventListener('change', () => {
  state.streamMaxBitrate = Number(qualitySelect.value) || 8_000_000;
  applyStreamSenderQuality();
});
stopStreamBtn.addEventListener('click', () => stopHostStream({ notify: true }));

unlockSoundBtn.addEventListener('click', () => {
  ensureViewerPlayback();
});

// Host Playback Controls
function togglePlayPause() {
  if (!isHost() || state.sourceMode !== 'file') return;
  ensureAudioContext();
  if (movieVideo.paused) {
    movieVideo.play().catch(() => {});
  } else {
    movieVideo.pause();
  }
}

playPauseBtn.addEventListener('click', togglePlayPause);
movieVideo.addEventListener('click', () => {
  if (isHost() && state.sourceMode === 'file') {
    togglePlayPause();
  }
});

movieVideo.addEventListener('play', () => {
  if (isHost() && state.sourceMode === 'file') {
    playPauseBtn.textContent = 'Pause';
    emitPlaybackSync(false);
  }
});

movieVideo.addEventListener('pause', () => {
  if (isHost() && state.sourceMode === 'file') {
    playPauseBtn.textContent = 'Play';
    emitPlaybackSync(false);
  }
});

movieVideo.addEventListener('timeupdate', () => {
  if (!isHost() || state.sourceMode !== 'file' || state.isSeeking) return;
  currentTimeLabel.textContent = formatTime(movieVideo.currentTime);
  if (Number.isFinite(movieVideo.duration) && movieVideo.duration > 0) {
    seekSlider.max = String(movieVideo.duration);
    seekSlider.value = String(movieVideo.currentTime);
  }
});

seekSlider.addEventListener('input', () => {
  if (!isHost() || state.sourceMode !== 'file') return;
  state.isSeeking = true;
  currentTimeLabel.textContent = formatTime(Number(seekSlider.value));
});

seekSlider.addEventListener('change', () => {
  if (!isHost() || state.sourceMode !== 'file') return;
  movieVideo.currentTime = Number(seekSlider.value);
  state.isSeeking = false;
  emitPlaybackSync(false);
});

function seekBy(deltaSeconds) {
  if (!isHost() || state.sourceMode !== 'file') return;
  const maxDur = Number.isFinite(movieVideo.duration)
    ? movieVideo.duration
    : movieVideo.currentTime + Math.max(0, deltaSeconds);
  movieVideo.currentTime = Math.min(maxDur, Math.max(0, movieVideo.currentTime + deltaSeconds));
  currentTimeLabel.textContent = formatTime(movieVideo.currentTime);
  seekSlider.value = String(movieVideo.currentTime);
  emitPlaybackSync(false);
}

back10Btn.addEventListener('click', () => seekBy(-10));
fwd10Btn.addEventListener('click', () => seekBy(10));

// Volume & Audio Controls
movieVolSlider.addEventListener('input', () => {
  state.movieVolume = Number(movieVolSlider.value) / 100;
  state.movieMuted = state.movieVolume === 0;
  applyEffectiveMovieVolume();
});

movieMuteBtn.addEventListener('click', () => {
  state.movieMuted = !state.movieMuted;
  applyEffectiveMovieVolume();
});

voiceVolSlider.addEventListener('input', () => {
  state.voiceVolume = Number(voiceVolSlider.value) / 100;
  applyVoiceVolume();
});

autoDuckBtn.addEventListener('click', () => {
  state.autoDuck = !state.autoDuck;
  autoDuckBtn.classList.toggle('active', state.autoDuck);
  autoDuckBtn.textContent = state.autoDuck ? 'Auto-Duck: On' : 'Auto-Duck: Off';
  autoDuckBtn.setAttribute('aria-pressed', String(state.autoDuck));
  applyEffectiveMovieVolume();
  savePrefs();
});
movieVolSlider.addEventListener('change', savePrefs);
voiceVolSlider.addEventListener('change', savePrefs);

micToggleBtn.addEventListener('click', () => {
  setMicEnabled(!state.micEnabled);
});

fitModeBtn.addEventListener('click', () => {
  const isCover = videoViewport.classList.toggle('fit-cover');
  fitModeBtn.textContent = isCover ? 'Fit: Zoom' : 'Fit: Full';
});

// Chat
chatForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const text = chatInput.value.trim();
  if (!text || !state.socket) return;
  state.socket.emit('chat-message', { text });
  chatInput.value = '';
});

chatToggleBtn.addEventListener('click', () => setChatOpen(!state.chatOpen));
closeChatBtn.addEventListener('click', () => setChatOpen(false));

// Fullscreen + Auto-Hide Idle Controls
function toggleFullscreen() {
  const fsEl = document.fullscreenElement || document.webkitFullscreenElement;
  if (fsEl) {
    (document.exitFullscreen || document.webkitExitFullscreen)?.call(document).catch?.(() => {});
  } else {
    const req = playerStage.requestFullscreen || playerStage.webkitRequestFullscreen;
    req?.call(playerStage)?.catch?.(() => {});
  }
}

fullscreenBtn.addEventListener('click', toggleFullscreen);

function bumpControlsActivity() {
  playerStage.classList.remove('controls-idle');
  if (state.idleTimer) clearTimeout(state.idleTimer);
  const isFs = Boolean(document.fullscreenElement || document.webkitFullscreenElement);
  if (isFs || state.streamActive) {
    state.idleTimer = setTimeout(() => {
      if (document.activeElement !== chatInput && state.streamActive) {
        playerStage.classList.add('controls-idle');
      }
    }, 3500);
  }
}

playerStage.addEventListener('mousemove', bumpControlsActivity);
playerStage.addEventListener('touchstart', bumpControlsActivity, { passive: true });
playerStage.addEventListener('keydown', bumpControlsActivity);
document.addEventListener('fullscreenchange', () => {
  fullscreenBtn.textContent = document.fullscreenElement ? 'Exit Full' : 'Fullscreen';
  bumpControlsActivity();
});
document.addEventListener('webkitfullscreenchange', () => {
  fullscreenBtn.textContent = document.webkitFullscreenElement ? 'Exit Full' : 'Fullscreen';
  bumpControlsActivity();
});

// Keyboard Shortcuts
document.addEventListener('keydown', (e) => {
  if (partyView.hidden) return;
  if (e.ctrlKey || e.metaKey || e.altKey) return;

  const active = document.activeElement;
  const tag = active?.tagName;
  const isRangeInput = tag === 'INPUT' && active.type === 'range';
  const isTyping =
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    active?.isContentEditable ||
    (tag === 'INPUT' && !isRangeInput && active.type !== 'checkbox');
  if (isTyping) return;

  const key = e.key.toLowerCase();

  if (e.code === 'Space' || key === 'k') {
    e.preventDefault();
    togglePlayPause();
  } else if (e.key === 'ArrowLeft' || key === 'j') {
    // Let focused volume sliders keep native arrow behaviour
    if (isRangeInput && active !== seekSlider && e.key === 'ArrowLeft') return;
    e.preventDefault();
    seekBy(-10);
  } else if (e.key === 'ArrowRight' || key === 'l') {
    if (isRangeInput && active !== seekSlider && e.key === 'ArrowRight') return;
    e.preventDefault();
    seekBy(10);
  } else if (key === 'm') {
    setMicEnabled(!state.micEnabled);
  } else if (key === 'c') {
    setChatOpen(!state.chatOpen);
  } else if (key === 'f') {
    toggleFullscreen();
  }
});

// Room code field: accept pasted invite links, keep it clean and uppercase
roomInput.addEventListener('paste', (e) => {
  const code = parseRoomInput(e.clipboardData?.getData('text') || '');
  if (code) {
    e.preventDefault();
    roomInput.value = code;
  }
});
roomInput.addEventListener('input', () => {
  const clean = roomInput.value.toUpperCase().replace(/[^A-Z0-9_-]/g, '');
  if (clean !== roomInput.value) roomInput.value = clean;
});

// Network + tab visibility
window.addEventListener('offline', () => {
  if (state.socket) applyConnectionState('offline');
});
window.addEventListener('online', () => {
  if (state.socket && lastConnKind === 'offline') applyConnectionState('reconnecting');
});
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) {
    hiddenUnread = 0;
    updateDocTitle();
    if (!partyView.hidden) acquireWakeLock();
  }
});

// Screen capture isn't available on most phones: hide the button instead of failing silently
if (!navigator.mediaDevices?.getDisplayMedia) {
  shareTabBtn.hidden = true;
}

buildReactionBar();

// Restore saved preferences
const prefs = loadPrefs();
if (typeof prefs.name === 'string') nameInput.value = prefs.name;
if (typeof prefs.mic === 'boolean') joinMicCheckbox.checked = prefs.mic;
if (Number.isFinite(prefs.movieVolume)) {
  state.movieVolume = Math.min(1, Math.max(0, prefs.movieVolume));
  movieVolSlider.value = String(Math.round(state.movieVolume * 100));
}
if (Number.isFinite(prefs.voiceVolume)) {
  state.voiceVolume = Math.min(1, Math.max(0, prefs.voiceVolume));
  voiceVolSlider.value = String(Math.round(state.voiceVolume * 100));
}
if (typeof prefs.autoDuck === 'boolean') {
  state.autoDuck = prefs.autoDuck;
  autoDuckBtn.classList.toggle('active', state.autoDuck);
  autoDuckBtn.textContent = state.autoDuck ? 'Auto-Duck: On' : 'Auto-Duck: Off';
}
autoDuckBtn.setAttribute('aria-pressed', String(state.autoDuck));
micToggleBtn.setAttribute('aria-pressed', 'false');

// Initial room pre-fill from URL (invite link) or a fresh random code
const params = new URLSearchParams(window.location.search);
const presetRoom = parseRoomInput(params.get('room') || '');
if (presetRoom) {
  roomInput.value = presetRoom;
  inviteBanner.textContent = `You're invited to room ${presetRoom}. Enter your name and join!`;
  inviteBanner.hidden = false;
} else {
  roomInput.value = generateRoomCode();
}
