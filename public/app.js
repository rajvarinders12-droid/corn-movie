import {
  createAutoTransport,
  generateRoomCode,
  getIceServers,
  parseRoomInput,
  REACTION_EMOJIS,
} from './transport.js';
import {
  buildDisplayMediaOptions,
  buildMicConstraints,
  computeRmsDb,
  evaluateDisplayAudio,
  createSpeakingDetector,
  levelToMeter,
  pickFallbackDevice,
  tuneVoiceSdp,
  VOICE_MAX_BITRATE_BPS,
} from './voice-utils.js';
import { avatarHue, linkify, mentionsName, shouldGroup, typingLabel } from './chat-utils.js';
import { createIcon, setIcon } from './icons.js';
import { fetchRemoteIceServers, hasRelayServer, mergeIceServers, probeRelay } from './network-utils.js';
import {
  assessStreamHealth,
  assessViewerStream,
  buildFfmpegFixCommand,
  captureVideoSafely,
  chooseDegradationPreference,
  computeStreamDownscaleFactor,
  inspectMovieFileRisk,
  preferStreamingCodecs,
  recoveryBackoffMs,
} from './stream-utils.js';
import {
  activeSubtitleText,
  decodeSubMessage,
  decodeSubtitleBuffer,
  encodeSubMessage,
  MAX_SUBTITLE_BYTES,
  parseSubtitles,
} from './subtitle-utils.js';
import { addRecentRoom, averageRgb, timeAgoLabel, toAmbientCss } from './ui-utils.js';

const lobbyView = document.getElementById('lobbyView');
const partyView = document.getElementById('partyView');
const joinForm = document.getElementById('joinForm');
const nameInput = document.getElementById('nameInput');
const roomInput = document.getElementById('roomInput');
const createPartyBtn = document.getElementById('createPartyBtn');
const copyFfmpegBtn = document.getElementById('copyFfmpegBtn');
const waitingHelp = document.getElementById('waitingHelp');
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
const emojiBtn = document.getElementById('emojiBtn');
const emojiPanel = document.getElementById('emojiPanel');
const controlsBar = document.getElementById('controlsBar');
const reactionLayer = document.getElementById('reactionLayer');
const toastContainer = document.getElementById('toastContainer');
const micDeviceSelect = document.getElementById('micDeviceSelect');
const micMeterFill = document.getElementById('micMeterFill');
const typingIndicator = document.getElementById('typingIndicator');
const chatSoundBtn = document.getElementById('chatSoundBtn');
const subtitleBtn = document.getElementById('subtitleBtn');
const subtitleFileInput = document.getElementById('subtitleFileInput');
const subOffsetGroup = document.getElementById('subOffsetGroup');
const subOffsetMinusBtn = document.getElementById('subOffsetMinusBtn');
const subOffsetPlusBtn = document.getElementById('subOffsetPlusBtn');
const subOffsetLabel = document.getElementById('subOffsetLabel');
const subtitleRemoveBtn = document.getElementById('subtitleRemoveBtn');
const subtitleLayer = document.getElementById('subtitleLayer');
const ccBtn = document.getElementById('ccBtn');
const cinemaBtn = document.getElementById('cinemaBtn');
const ambientGlow = document.getElementById('ambientGlow');
const recentRooms = document.getElementById('recentRooms');
const recentRoomsList = document.getElementById('recentRoomsList');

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
  micSrcNode: null,
  micAnalyserNode: null,
  micDeviceId: '',
  localSpeaking: false,
  chatSound: true,
  soundLocked: false, // browser refused unmuted autoplay; video plays muted until a tap
  viewerVideoReady: false,
  streamConnectFailed: false,
  videoRecovering: false, // viewer: the picture froze and we are re-establishing the video link
  relayConfigured: false,
  relayStatus: 'unknown', // 'unknown' | 'ok' | 'none' | 'dead'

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
  healthDownscale: 1, // extra downscale the watchdog applies when the stream stalls
  movieVolume: 1,
  movieMuted: false,
  voiceVolume: 1,
  autoDuck: true,
  chatOpen: true,
  unreadCount: 0,
  isSeeking: false,
  idleTimer: null,

  // Subtitles (host holds the cues; viewers only ever receive the text of the current line)
  subCues: [],
  subName: '',
  subOffset: 0, // seconds; positive = show lines later
  subLastText: '',
  subVisible: true,
  subsAvailable: false, // viewer: the host announced a subtitle track
  subTimer: null,

  cinema: false,
  emojiOpen: false,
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

function showWarning(message, { copyText = '' } = {}) {
  soundWarningText.textContent = message;
  copyFfmpegBtn.hidden = !copyText;
  copyFfmpegBtn.dataset.copy = copyText;
  soundWarningBanner.hidden = false;
}

function hideWarning() {
  soundWarningBanner.hidden = true;
  copyFfmpegBtn.hidden = true;
}

/* ==================== UX helpers: toasts, prefs, status, reactions ==================== */

const PREFS_KEY = 'movieGang.prefs.v1';
const BASE_TITLE = document.title;
let hiddenUnread = 0;
let lastConnKind = null;
let wakeLock = null;

// Push-to-talk (hold V)
let pttHeld = false;
let pttPrev = false;
let pttStartPromise = null;

// Smooth ducking
const DUCK_LEVEL = 0.45;
const DUCK_HOLD_MS = 600;
const DUCK_ATTACK_TC = 0.08;
const DUCK_RELEASE_TC = 0.5;
let duckHoldUntil = 0;
let duckHoldTimer = null;
let lastDuckFactor = 1;
let viewerVolTimer = null;
let viewerVolTarget = 1;
let viewerVolTc = 0.1;

// Chat rendering / sending state
const renderedMsgIds = new Set();
const pendingChat = new Map(); // clientId -> { el, text, timer }
let lastRenderedMsg = null;
const typingMap = new Map(); // participantId -> { name, expiresAt }
let typingRenderTimer = null;
let typingIdleTimer = null;
let lastTypingSentAt = 0;
let iAmTyping = false;
const CHAT_ACK_TIMEOUT_MS = 8000;
const TYPING_SEND_INTERVAL_MS = 2000;
const TYPING_IDLE_MS = 3000;
const TYPING_EXPIRY_MS = 5000;

// Remote voice <audio> elements the browser refused to autoplay (iOS Safari especially)
const blockedAudio = new Set();
let audioHintShown = false;
let relayWarned = false;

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
        micDeviceId: state.micDeviceId,
        chatSound: state.chatSound,
        subs: state.subVisible,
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

let joiningVia = 'join'; // which button started the join: 'create' | 'join'

function setJoining(joining, label) {
  const active = joiningVia === 'create' ? createPartyBtn : joinBtn;
  createPartyBtn.disabled = joining;
  joinBtn.disabled = joining;
  joinForm.classList.toggle('is-joining', joining);
  for (const btn of [createPartyBtn, joinBtn]) {
    const isActive = joining && btn === active;
    btn.classList.toggle('is-loading', isActive);
    btn.textContent = isActive ? label || 'Joining...' : btn.dataset.label;
  }
}

function updateDocTitle() {
  if (partyView.hidden) {
    document.title = BASE_TITLE;
    return;
  }
  const prefix = hiddenUnread > 0 ? `(${hiddenUnread}) ` : '';
  // A hidden tab can freeze a file stream for friends: make the tab strip say so
  const keepOpen = document.hidden && isHost() && state.streamActive && state.sourceMode === 'file' ? 'Keep tab visible - ' : '';
  document.title = `${prefix}${keepOpen}Room ${state.roomId} - DDfans`;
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

function buildEmojiPanel() {
  REACTION_EMOJIS.forEach((emoji) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'reaction-btn';
    btn.textContent = emoji;
    btn.setAttribute('aria-label', `React with ${emoji}`);
    btn.addEventListener('click', () => {
      state.socket?.emit('reaction', { emoji });
      // On a phone the panel would sit over the picture: send, then get out of the way
      if (isPhoneLayout()) setEmojiOpen(false);
    });
    emojiPanel.appendChild(btn);
  });
}

/** Keep the panel above the smiley button, but never poking out of the screen. */
function positionEmojiPanel() {
  const bar = controlsBar.getBoundingClientRect();
  const btn = emojiBtn.getBoundingClientRect();
  const width = emojiPanel.offsetWidth;
  const center = btn.left + btn.width / 2 - bar.left;
  const left = Math.max(8, Math.min(center - width / 2, bar.width - width - 8));
  emojiPanel.style.left = `${Math.round(left)}px`;
}

function setEmojiOpen(open) {
  if (open === state.emojiOpen) return;
  state.emojiOpen = open;
  emojiPanel.hidden = !open;
  emojiBtn.setAttribute('aria-expanded', String(open));
  emojiBtn.classList.toggle('is-open', open);
  controlsBar.classList.toggle('emoji-open', open);
  if (open) positionEmojiPanel();
  bumpControlsActivity(); // the controls must not fade away under an open panel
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

function currentDuckFactor() {
  if (!state.autoDuck) return 1;
  const now = performance.now();
  if (someoneIsSpeaking()) {
    duckHoldUntil = now + DUCK_HOLD_MS;
    return DUCK_LEVEL;
  }
  if (now < duckHoldUntil) {
    // Keep ducked a moment after the last speaker stops, then release smoothly
    clearTimeout(duckHoldTimer);
    duckHoldTimer = setTimeout(applyEffectiveMovieVolume, duckHoldUntil - now + 20);
    return DUCK_LEVEL;
  }
  return 1;
}

function rampViewerVolume(target, timeConstantS) {
  viewerVolTarget = target;
  viewerVolTc = timeConstantS;
  if (viewerVolTimer) return;
  let last = performance.now();
  viewerVolTimer = setInterval(() => {
    const now = performance.now();
    const dt = (now - last) / 1000;
    last = now;
    const current = movieVideo.volume;
    const next = current + (viewerVolTarget - current) * (1 - Math.exp(-dt / viewerVolTc));
    if (Math.abs(viewerVolTarget - next) < 0.01) {
      movieVideo.volume = viewerVolTarget;
      clearInterval(viewerVolTimer);
      viewerVolTimer = null;
    } else {
      movieVideo.volume = Math.max(0, Math.min(1, next));
    }
  }, 40);
}

function applyEffectiveMovieVolume() {
  const base = state.movieMuted ? 0 : state.movieVolume;
  const duck = currentDuckFactor();
  const effective = Math.max(0, Math.min(1, base * duck));

  // Smooth only when ducking changes; a user dragging the slider must feel instant
  const duckChanged = duck !== lastDuckFactor;
  lastDuckFactor = duck;
  const timeConstant = duckChanged ? (duck < 1 ? DUCK_ATTACK_TC : DUCK_RELEASE_TC) : 0.02;

  if (isHost() && state.hostLocalGain && state.audioCtx) {
    const targetGain = state.sourceMode === 'tab' ? 0 : effective;
    state.hostLocalGain.gain.setTargetAtTime(targetGain, state.audioCtx.currentTime, timeConstant);
  } else {
    movieVideo.muted = state.soundLocked || (effective === 0 && state.movieMuted);
    if (duckChanged) {
      rampViewerVolume(effective, timeConstant);
    } else {
      if (viewerVolTimer) {
        clearInterval(viewerVolTimer);
        viewerVolTimer = null;
      }
      movieVideo.volume = effective;
    }
  }

  const muted = state.movieMuted || state.movieVolume === 0;
  if (movieMuteBtn.dataset.icon !== (muted ? 'volumeOff' : 'volume')) {
    setIcon(movieMuteBtn, muted ? 'volumeOff' : 'volume', muted ? 'Movie muted' : 'Movie sound', {
      title: muted ? 'Movie muted (click to unmute)' : 'Movie volume (click to mute)',
    });
  }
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

/**
 * STUN is built in. TURN relays come from the site's own /api/ice (credentials live in server env
 * vars, never in the repo). Runs for every transport mode, not just Socket.IO.
 */
async function loadIceServers() {
  const remote = await fetchRemoteIceServers((url, init) => fetch(url, init));
  state.iceServers = mergeIceServers(remote, getIceServers());
  state.relayConfigured = hasRelayServer(state.iceServers);
}

function relayAdvice() {
  if (state.relayStatus === 'ok') {
    return 'Even the relay server could not connect the video. Ask the host to check their internet and rejoin.';
  }
  return "Your network (or the host's) blocks direct video connections, and this site has no working relay (TURN) server. Try switching between Wi-Fi and mobile data, or ask the site owner to add a TURN server (see README).";
}

/** Tell people up front, instead of letting them stare at a black screen. */
function checkRelayInBackground() {
  if (!state.relayConfigured) {
    state.relayStatus = 'none';
  } else {
    probeRelay(state.iceServers, window.RTCPeerConnection).then(({ relay }) => {
      state.relayStatus = relay ? 'ok' : 'dead';
      if (!relay) warnAboutRelay('The relay (TURN) server did not respond.');
    });
    return;
  }
  warnAboutRelay('No relay (TURN) server is set up.');
}

function warnAboutRelay(reason) {
  console.warn(`[network] ${reason} Friends on mobile data or strict Wi-Fi may get a black screen or no voice.`);
  if (relayWarned) return;
  relayWarned = true;
  showToast(`${reason} Friends on mobile data or strict Wi-Fi may see a black screen or hear no voice.`, 'warn', 8000);
}

/* ==================== UI Rendering ==================== */

const seenChipIds = new Set(); // so only brand-new people play the pop-in animation

function renderParticipants() {
  participantsBar.innerHTML = '';
  const list = Array.from(state.participants.values());

  list.forEach((p) => {
    const chip = document.createElement('div');
    const isNew = !seenChipIds.has(p.id);
    seenChipIds.add(p.id);
    chip.className = `participant-chip${p.speaking ? ' speaking' : ''}${isNew ? ' chip-new' : ''}`;

    const avatar = document.createElement('span');
    avatar.className = 'avatar-circle';
    avatar.textContent = (p.name || '?').trim().charAt(0).toUpperCase();
    // Everyone keeps the same colour on every screen, no setup needed
    const hue = avatarHue(p.name);
    avatar.style.background = `linear-gradient(135deg, hsl(${hue} 72% 55%), hsl(${(hue + 50) % 360} 62% 34%))`;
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
      hostTag.append(createIcon('crown'), 'Host');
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

  updateSubtitleUI();
  updateWaitingVisibility();
}

function updateWaitingVisibility() {
  if (!state.viewerRemoteStream) {
    state.viewerVideoReady = false;
    state.streamConnectFailed = false;
  }
  // A viewer only has "video" once frames are actually flowing, not merely once tracks negotiated
  const viewerReady = Boolean(state.viewerRemoteStream && state.streamActive && state.viewerVideoReady);
  const hasVideo = isHost() ? state.streamActive : viewerReady;
  waitingOverlay.hidden = hasVideo;
  document.body.classList.toggle('is-streaming', Boolean(state.streamActive && isHost()));

  const connecting = !isHost() && state.streamActive && !viewerReady;
  waitingOverlay.classList.toggle('is-connecting', connecting);
  let spinner = waitingOverlay.querySelector('.overlay-spinner');
  if (connecting) {
    waitingTitle.textContent = state.streamConnectFailed
      ? "Couldn't connect the video"
      : state.videoRecovering
        ? 'Reconnecting the video...'
        : 'Connecting to the stream...';
    waitingSubtitle.textContent = state.streamConnectFailed
      ? 'Voice and chat can still work.'
      : state.videoRecovering
        ? 'The picture froze, so we are re-establishing the link with the host. Sound and chat keep working.'
        : 'The host is streaming. Hang tight while your video connects.';
    waitingHelp.hidden = !state.streamConnectFailed;
    if (state.streamConnectFailed) waitingHelp.textContent = relayAdvice();
    if (state.streamConnectFailed) spinner?.remove();
    else if (!spinner) {
      spinner = document.createElement('div');
      spinner.className = 'overlay-spinner';
      waitingTitle.parentElement.prepend(spinner);
    }
  } else {
    waitingHelp.hidden = true;
    spinner?.remove();
  }
}

function selfDisplayName() {
  return state.participants.get(state.selfId)?.name || nameInput.value.trim();
}

function formatChatTime(ts) {
  return new Date(ts || Date.now()).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

/** Message text -> DOM nodes. Never innerHTML: text is inserted as text nodes, links as safe <a>. */
function buildChatText(text) {
  const body = document.createElement('div');
  body.className = 'chat-text';
  for (const seg of linkify(text)) {
    if (seg.type === 'link') {
      const a = document.createElement('a');
      a.href = seg.href;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.textContent = seg.text;
      body.appendChild(a);
    } else {
      body.appendChild(document.createTextNode(seg.text));
    }
  }
  return body;
}

function buildChatBubble(msg, { isSelf, grouped, mention }) {
  const item = document.createElement('div');
  item.className = `chat-msg${isSelf ? ' self' : ''}${grouped ? ' grouped' : ''}${mention ? ' mention' : ''}`;
  if (msg.id) item.dataset.msgId = msg.id;

  if (!grouped) {
    const meta = document.createElement('div');
    meta.className = 'chat-meta';
    const sender = document.createElement('span');
    sender.className = 'chat-sender';
    sender.textContent = isSelf ? `${msg.senderName} (You)` : msg.senderName;
    sender.style.color = `hsl(${avatarHue(msg.senderName)} 85% 78%)`;
    const time = document.createElement('span');
    time.textContent = formatChatTime(msg.timestamp);
    meta.append(sender, time);
    item.appendChild(meta);
  }
  item.appendChild(buildChatText(msg.text));
  return item;
}

function playChatBlip() {
  const ctx = state.audioCtx;
  if (!ctx || ctx.state !== 'running') return;
  const t0 = ctx.currentTime;
  [[880, 0], [1175, 0.09]].forEach(([freq, offset]) => {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0.0001, t0 + offset);
    gain.gain.exponentialRampToValueAtTime(0.05, t0 + offset + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + offset + 0.13);
    osc.connect(gain).connect(ctx.destination);
    osc.start(t0 + offset);
    osc.stop(t0 + offset + 0.15);
  });
}

function updateChatSoundBtn() {
  setIcon(chatSoundBtn, state.chatSound ? 'bell' : 'bellOff', state.chatSound ? 'Sound: On' : 'Sound: Off', {
    title: state.chatSound ? 'New-message sound is on' : 'New-message sound is off',
  });
  chatSoundBtn.setAttribute('aria-pressed', String(state.chatSound));
}

function scrollChatToBottom() {
  chatMessages.scrollTop = chatMessages.scrollHeight;
}

/**
 * Render one chat message. `silent` is used for history replayed to a late joiner: it must not
 * beep, count as unread, or pop toasts.
 */
function appendChatMessage(msg, { silent = false } = {}) {
  if (!msg || typeof msg.text !== 'string') return;

  if (msg.system) {
    const item = document.createElement('div');
    item.className = 'chat-msg system';
    item.textContent = msg.text;
    chatMessages.appendChild(item);
    lastRenderedMsg = msg;
    scrollChatToBottom();
    return;
  }

  // Echo of a message we already show: confirm the pending bubble instead of adding a second
  if (msg.clientId && pendingChat.has(msg.clientId)) {
    if (msg.id) renderedMsgIds.add(msg.id);
    markChatSent(msg.clientId, msg);
    return;
  }
  if (msg.id && renderedMsgIds.has(msg.id)) return;
  if (msg.id) renderedMsgIds.add(msg.id);

  const isSelf = msg.senderId === state.selfId;
  const mention = !isSelf && mentionsName(msg.text, selfDisplayName());
  const grouped = shouldGroup(lastRenderedMsg, msg);
  chatMessages.appendChild(buildChatBubble(msg, { isSelf, grouped, mention }));
  lastRenderedMsg = msg;

  // They sent a message, so they are obviously done typing
  if (typingMap.delete(msg.senderId)) renderTypingIndicator();

  const stick = chatMessages.scrollHeight - chatMessages.scrollTop - chatMessages.clientHeight < 140;
  if (stick || isSelf) scrollChatToBottom();

  if (silent || isSelf) return;

  if (document.hidden) {
    hiddenUnread += 1;
    updateDocTitle();
  }
  if (!state.chatOpen) {
    state.unreadCount += 1;
    unreadBadge.textContent = String(state.unreadCount);
    unreadBadge.hidden = false;
    showChatToast(msg.senderName, msg.text);
  }
  if (state.chatSound && (document.hidden || !state.chatOpen || mention)) playChatBlip();
}

/* ---- sending: optimistic bubble -> sent / failed(+retry) ---- */

function newClientId() {
  return `c${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

function setBubbleStatus(el, status) {
  el.classList.toggle('pending', status === 'pending');
  el.classList.toggle('failed', status === 'failed');
  el.querySelector('.chat-status')?.remove();
  if (status === 'sent') return;

  const line = document.createElement('div');
  line.className = 'chat-status';
  if (status === 'pending') {
    line.textContent = 'Sending...';
  } else {
    line.textContent = 'Not sent ';
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.className = 'retry-btn';
    retry.textContent = 'Retry';
    retry.addEventListener('click', () => retryChat(el.dataset.clientId));
    line.appendChild(retry);
  }
  el.appendChild(line);
}

function markChatSent(clientId, serverMsg) {
  const entry = pendingChat.get(clientId);
  if (!entry) return;
  clearTimeout(entry.timer);
  pendingChat.delete(clientId);
  if (serverMsg?.id) {
    renderedMsgIds.add(serverMsg.id);
    entry.el.dataset.msgId = serverMsg.id;
  }
  setBubbleStatus(entry.el, 'sent');
}

function markChatFailed(clientId) {
  const entry = pendingChat.get(clientId);
  if (!entry) return;
  clearTimeout(entry.timer);
  entry.timer = null;
  setBubbleStatus(entry.el, 'failed');
}

function emitChat(clientId) {
  const entry = pendingChat.get(clientId);
  if (!entry || !state.socket) {
    markChatFailed(clientId);
    return;
  }
  clearTimeout(entry.timer);
  entry.timer = setTimeout(() => markChatFailed(clientId), CHAT_ACK_TIMEOUT_MS);
  state.socket.emit('chat-message', { text: entry.text, clientId }, (res) => {
    if (!pendingChat.has(clientId)) return;
    if (res?.ok) markChatSent(clientId, res.message);
    else markChatFailed(clientId);
  });
}

function retryChat(clientId) {
  const entry = pendingChat.get(clientId);
  if (!entry) return;
  setBubbleStatus(entry.el, 'pending');
  emitChat(clientId); // same clientId: the server/transport dedupes if it actually got through
}

function canSendChat() {
  if (!state.socket) return false;
  if (lastConnKind === 'offline' || lastConnKind === 'reconnecting') {
    showToast("You're offline. Your message wasn't sent.", 'warn');
    return false;
  }
  return true;
}

function sendChatMessage(rawText) {
  const text = rawText.trim();
  if (!text || !canSendChat()) return false;

  const clientId = newClientId();
  const msg = {
    senderId: state.selfId,
    senderName: selfDisplayName() || 'You',
    text: text.slice(0, 500),
    timestamp: Date.now(),
  };
  const grouped = shouldGroup(lastRenderedMsg, msg);
  const el = buildChatBubble(msg, { isSelf: true, grouped, mention: false });
  el.dataset.clientId = clientId;
  chatMessages.appendChild(el);
  lastRenderedMsg = msg;
  pendingChat.set(clientId, { el, text: msg.text, timer: null });
  setBubbleStatus(el, 'pending');
  scrollChatToBottom();
  emitChat(clientId);
  return true;
}

/* ---- typing indicator ---- */

function sendTyping(typing) {
  if (!state.socket) return;
  iAmTyping = typing;
  if (typing) lastTypingSentAt = Date.now();
  state.socket.emit('typing', { typing });
}

function onChatInput() {
  if (!chatInput.value.trim()) {
    if (iAmTyping) sendTyping(false);
    clearTimeout(typingIdleTimer);
    return;
  }
  if (!iAmTyping || Date.now() - lastTypingSentAt >= TYPING_SEND_INTERVAL_MS) sendTyping(true);
  clearTimeout(typingIdleTimer);
  typingIdleTimer = setTimeout(() => {
    if (iAmTyping) sendTyping(false);
  }, TYPING_IDLE_MS);
}

function stopTyping() {
  clearTimeout(typingIdleTimer);
  if (iAmTyping) sendTyping(false);
}

function renderTypingIndicator() {
  const now = Date.now();
  for (const [id, entry] of typingMap) {
    if (entry.expiresAt <= now) typingMap.delete(id);
  }
  typingIndicator.textContent = typingLabel(Array.from(typingMap.values()).map((e) => e.name));
  clearTimeout(typingRenderTimer);
  if (typingMap.size > 0) {
    const next = Math.min(...Array.from(typingMap.values()).map((e) => e.expiresAt));
    typingRenderTimer = setTimeout(renderTypingIndicator, Math.max(50, next - now + 30));
  }
}

function handleParticipantTyping({ participantId, name, typing }) {
  if (!participantId || participantId === state.selfId) return;
  if (typing) typingMap.set(participantId, { name: name || 'Someone', expiresAt: Date.now() + TYPING_EXPIRY_MS });
  else typingMap.delete(participantId);
  renderTypingIndicator();
}

function resetChatState() {
  renderedMsgIds.clear();
  for (const entry of pendingChat.values()) clearTimeout(entry.timer);
  pendingChat.clear();
  lastRenderedMsg = null;
  typingMap.clear();
  clearTimeout(typingRenderTimer);
  clearTimeout(typingIdleTimer);
  iAmTyping = false;
  typingIndicator.textContent = '';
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

async function getMicStream(deviceId) {
  try {
    return await navigator.mediaDevices.getUserMedia(buildMicConstraints(deviceId));
  } catch (err) {
    // A remembered device that was unplugged / renamed must not lock the user out of voice
    if (deviceId && (err?.name === 'OverconstrainedError' || err?.name === 'NotFoundError')) {
      state.micDeviceId = '';
      return navigator.mediaDevices.getUserMedia(buildMicConstraints(''));
    }
    throw err;
  }
}

function adoptMicStream(stream) {
  state.localMicStream = stream;
  const track = stream.getAudioTracks()[0];
  const actualId = track?.getSettings?.().deviceId;
  if (actualId) state.micDeviceId = actualId;
  track?.addEventListener('ended', () => handleMicTrackEnded(track));
  startMicSpeakingDetector(stream);
}

async function startLocalMic() {
  if (state.localMicStream) return state.localMicStream;
  const stream = await getMicStream(state.micDeviceId);
  adoptMicStream(stream);
  refreshMicDevices(); // labels are only available after permission is granted
  return stream;
}

function stopMicSpeakingDetector() {
  if (state.micCheckTimer) {
    clearInterval(state.micCheckTimer);
    state.micCheckTimer = null;
  }
  try {
    state.micSrcNode?.disconnect();
    state.micAnalyserNode?.disconnect();
  } catch {
    // already disconnected
  }
  state.micSrcNode = null;
  state.micAnalyserNode = null;
  setMeterLevel(0);
}

function setMeterLevel(fraction) {
  const pct = Math.round(Math.max(0, Math.min(1, fraction)) * 100);
  micMeterFill.style.width = `${pct}%`;
  micMeterFill.dataset.level = pct > 85 ? 'hot' : pct > 60 ? 'warm' : 'ok';
}

function startMicSpeakingDetector(stream) {
  stopMicSpeakingDetector();
  const ctx = ensureAudioContext();
  if (!ctx) return;
  try {
    const src = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    src.connect(analyser); // analysis only: never routed to the speakers (no echo)
    state.micSrcNode = src;
    state.micAnalyserNode = analyser;
    const buf = new Uint8Array(analyser.fftSize);
    const detector = createSpeakingDetector();

    state.micCheckTimer = setInterval(() => {
      analyser.getByteTimeDomainData(buf);
      const db = computeRmsDb(buf);
      setMeterLevel(state.micEnabled ? levelToMeter(db) : 0);

      let speakingNow = false;
      if (state.micEnabled) speakingNow = detector.update(db, performance.now());
      else detector.reset();

      if (speakingNow !== state.localSpeaking) {
        state.localSpeaking = speakingNow;
        updateSelfSpeaking(speakingNow);
      }
    }, 60);
  } catch {
    // Speaking indicator / meter are optional
  }
}

/* ---- microphone device picker ---- */

async function refreshMicDevices() {
  if (!navigator.mediaDevices?.enumerateDevices) return;
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const inputs = devices.filter((d) => d.kind === 'audioinput' && d.deviceId);
    micDeviceSelect.textContent = '';
    inputs.forEach((d, idx) => {
      const opt = document.createElement('option');
      opt.value = d.deviceId;
      opt.textContent = d.label || `Microphone ${idx + 1}`;
      micDeviceSelect.appendChild(opt);
    });
    if (inputs.some((d) => d.deviceId === state.micDeviceId)) micDeviceSelect.value = state.micDeviceId;
    micDeviceSelect.hidden = inputs.length < 2; // a picker with one choice is just clutter
  } catch {
    // enumerateDevices can fail in locked-down contexts
  }
}

async function switchMicDevice(deviceId) {
  const wasEnabled = state.micEnabled;
  let stream;
  try {
    stream = await getMicStream(deviceId);
  } catch {
    showToast('Could not switch microphone.', 'warn');
    refreshMicDevices();
    return false;
  }
  const old = state.localMicStream;
  adoptMicStream(stream);
  stream.getAudioTracks().forEach((t) => {
    t.enabled = wasEnabled;
  });
  for (const peerId of state.voicePeers.keys()) attachMicToVoicePeer(peerId); // replaceTrack
  old?.getTracks().forEach((t) => t.stop());
  refreshMicDevices();
  savePrefs();
  return true;
}

async function handleMicTrackEnded(track) {
  if (state.localMicStream?.getAudioTracks()[0] !== track) return; // an old, replaced track
  let fallbackId = '';
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    fallbackId = pickFallbackDevice(devices, state.micDeviceId);
  } catch {
    // fall through to "mic off"
  }
  if (fallbackId && (await switchMicDevice(fallbackId))) {
    const label = micDeviceSelect.selectedOptions[0]?.textContent || 'another microphone';
    showToast(`Mic disconnected, switched to ${label}`, 'warn', 4500);
    return;
  }
  state.localMicStream?.getTracks().forEach((t) => t.stop());
  state.localMicStream = null;
  stopMicSpeakingDetector();
  await setMicEnabled(false);
  showToast('Mic disconnected.', 'warn', 4500);
}

navigator.mediaDevices?.addEventListener?.('devicechange', () => {
  refreshMicDevices();
});

function updateMicButtonUI() {
  const micTitle = 'Toggle mic (M), or hold V to talk';
  if (pttHeld) setIcon(micToggleBtn, 'mic', 'Talking (V)', { title: micTitle });
  else setIcon(micToggleBtn, state.micEnabled ? 'mic' : 'micOff', state.micEnabled ? 'Mic: On' : 'Mic: Off', { title: micTitle });
  micToggleBtn.classList.toggle('mic-on', state.micEnabled);
  micToggleBtn.classList.toggle('mic-off', !state.micEnabled);
  micToggleBtn.classList.toggle('ptt-active', pttHeld);
  micToggleBtn.setAttribute('aria-pressed', String(state.micEnabled));
}

/* ---- push-to-talk: hold V ---- */

async function pttStart() {
  if (pttHeld) return;
  pttHeld = true;
  pttPrev = state.micEnabled;
  updateMicButtonUI();
  if (!pttPrev) {
    pttStartPromise = setMicEnabled(true);
    await pttStartPromise;
  }
}

async function pttEnd() {
  if (!pttHeld) return;
  pttHeld = false;
  await pttStartPromise; // key released while the mic was still starting up
  pttStartPromise = null;
  if (!pttPrev && state.micEnabled) await setMicEnabled(false);
  else updateMicButtonUI();
}

function updateSelfSpeaking(speaking) {
  const me = state.participants.get(state.selfId);
  if (me) {
    me.speaking = speaking;
    renderParticipants();
  }
  state.socket?.emit('speaking-state', { speaking });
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

function tuneVoiceSender(sender) {
  try {
    const params = sender.getParameters();
    if (!params.encodings || params.encodings.length === 0) params.encodings = [{}];
    params.encodings[0].maxBitrate = VOICE_MAX_BITRATE_BPS;
    params.encodings[0].networkPriority = 'high';
    params.encodings[0].priority = 'high';
    sender.setParameters(params).catch(() => {});
  } catch {
    // Not supported before negotiation / by this browser: defaults are fine
  }
}

function tuneAllVoiceSenders(pc) {
  pc.getSenders().forEach((sender) => {
    if (sender.track?.kind === 'audio') tuneVoiceSender(sender);
  });
}

function playRemoteAudio(el) {
  el.play().then(
    () => blockedAudio.delete(el),
    () => {
      blockedAudio.add(el);
      if (!audioHintShown) {
        audioHintShown = true;
        showToast('Tap anywhere to hear your friends.', 'warn', 5000);
      }
    }
  );
}

function unlockBlockedAudio() {
  if (state.audioCtx?.state === 'suspended') state.audioCtx.resume().catch(() => {});
  if (state.soundLocked && !isHost()) ensureViewerPlayback();
  if (blockedAudio.size === 0) return;
  ensureAudioContext();
  for (const el of Array.from(blockedAudio)) playRemoteAudio(el);
}
// Touch screens only grant "user activation" on pointerup/touchend, mouse on pointerdown
for (const evt of ['pointerdown', 'pointerup', 'touchend', 'keydown']) {
  document.addEventListener(evt, unlockBlockedAudio, true);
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
    descVersion: 0, // bumped whenever a remote description starts being applied
  };
  state.voicePeers.set(peerId, entry);

  if (state.localMicStream) {
    state.localMicStream.getAudioTracks().forEach((track) => {
      tuneVoiceSender(pc.addTrack(track, state.localMicStream));
    });
  }

  pc.onnegotiationneeded = async () => {
    try {
      entry.makingOffer = true;
      const versionAtStart = entry.descVersion;
      const offer = await pc.createOffer();
      // The other side's offer may have arrived while we were creating ours (both people joined at
      // the same moment). Applying our now-stale offer would leave one direction without audio, so
      // drop it: the browser fires negotiationneeded again once we are stable.
      if (pc.signalingState !== 'stable' || entry.descVersion !== versionAtStart) return;
      offer.sdp = tuneVoiceSdp(offer.sdp);
      await pc.setLocalDescription(offer);
      tuneAllVoiceSenders(pc);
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
    playRemoteAudio(audioEl);
  };

  pc.onconnectionstatechange = () => {
    if (pc.connectionState === 'failed') {
      if (!entry.failureReported) {
        entry.failureReported = true;
        const name = state.participants.get(peerId)?.name || 'a friend';
        showToast(`Voice link to ${name} failed. Their network may block peer-to-peer.`, 'warn', 6000);
      }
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
    existingSender.replaceTrack(track).then(() => tuneVoiceSender(existingSender)).catch(() => {});
  } else {
    tuneVoiceSender(entry.pc.addTrack(track, state.localMicStream));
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

  // Subtitle lines travel host -> viewers over a tiny data channel (text only, no files)
  if (isHost()) {
    entry.subsChannel = pc.createDataChannel('subs');
    entry.subsChannel.onopen = () => sendSubSnapshot(entry);
  } else {
    pc.ondatachannel = ({ channel }) => {
      if (channel.label !== 'subs') return;
      channel.onmessage = (ev) => handleSubMessage(decodeSubMessage(ev.data));
    };
  }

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

  pc.oniceconnectionstatechange = () => handleStreamIceState(peerId, entry);

  return entry;
}

/** A video link that stays in "checking" or fails means the network blocks P2P: say so. */
function handleStreamIceState(peerId, entry) {
  const st = entry.pc.iceConnectionState;
  clearTimeout(entry.iceTimer);
  if (st === 'connected' || st === 'completed') return;
  if (st === 'failed') {
    reportStreamFailure(peerId);
    if (!isHost() && peerId === state.hostId) recoverViewerStream('ice-failed');
    return;
  }
  if (st === 'new' || st === 'checking' || st === 'disconnected') {
    entry.iceTimer = setTimeout(() => {
      const now = entry.pc.iceConnectionState;
      if (now === 'connected' || now === 'completed') return;
      reportStreamFailure(peerId);
      // A link that was working and then dropped for good: rebuild it instead of staying frozen
      if (!isHost() && peerId === state.hostId && state.viewerVideoReady) recoverViewerStream('ice-dropped');
    }, st === 'disconnected' ? 6000 : 12000);
  }
}

function reportStreamFailure(peerId) {
  if (isHost()) {
    const name = state.participants.get(peerId)?.name || 'a friend';
    const entry = state.streamPeers.get(peerId);
    if (entry && !entry.failureReported) {
      entry.failureReported = true;
      showToast(`Couldn't connect video to ${name}. Their network may block peer-to-peer; a relay (TURN) server is needed.`, 'warn', 7000);
    }
    return;
  }
  if (state.viewerVideoReady) return;
  state.streamConnectFailed = true;
  updateWaitingVisibility();
}

async function ensureViewerPlayback() {
  ensureAudioContext();
  try {
    state.soundLocked = false;
    movieVideo.muted = false;
    applyEffectiveMovieVolume();
    await movieVideo.play();
    soundUnlockOverlay.hidden = true;
  } catch {
    // The browser won't start sound without a tap (iOS always does this). Muted autoplay is always
    // allowed, so show the picture right away and let one tap turn the sound on.
    state.soundLocked = true;
    movieVideo.muted = true;
    await movieVideo.play().catch(() => {});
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
    params.degradationPreference = chooseDegradationPreference({
      sourceMode: state.sourceMode,
      maxBitrateBps: state.streamMaxBitrate,
    });
    params.encodings[0].maxBitrate = state.streamMaxBitrate;
    params.encodings[0].scaleResolutionDownBy =
      computeStreamDownscaleFactor({
        trackSettings: sender.track?.getSettings?.(),
        videoWidth: state.sourceMode === 'file' ? movieVideo.videoWidth : 0,
        videoHeight: state.sourceMode === 'file' ? movieVideo.videoHeight : 0,
      }) * state.healthDownscale;
    params.encodings[0].maxFramerate = 30;
    params.encodings[0].networkPriority = 'high';
    sender.setParameters(params).catch(() => {});
  } catch {
    // Ignore unsupported parameter fields
  }
}

/* ---- host stream watchdog: a stalled or starved video must fix itself, not leave friends on black ---- */

const HEALTH_INTERVAL_MS = 5000;
const HEALTH_MAX_DOWNSCALE = 3;
const HEALTH_RECOVER_CHECKS = 12; // 12 x 5 s of clean playback before easing the downscale back
let healthGoodChecks = 0;
let healthTimer = null;
let lastHiddenAt = 0;
const healthPrev = new Map(); // peerId -> last outbound-rtp sample
const healthStrikes = new Map(); // peerId -> consecutive bad checks

async function readVideoOutbound(pc) {
  const stats = await pc.getStats();
  let sample = null;
  stats.forEach((r) => {
    if (r.type === 'outbound-rtp' && r.kind === 'video') sample = r;
  });
  return sample;
}

async function checkStreamHealth() {
  if (!isHost() || !state.hostStream || state.streamPeers.size === 0) return;
  // A hidden tab is throttled by the browser; that is not the network's fault, so never downscale for it
  const recentlyHidden = document.hidden || Date.now() - lastHiddenAt < HEALTH_INTERVAL_MS * 1.5;
  const playing =
    !recentlyHidden && (state.sourceMode === 'tab' || (!movieVideo.paused && !movieVideo.ended && !movieVideo.seeking));
  let worst = 'ok';

  for (const [peerId, entry] of state.streamPeers) {
    try {
      if (entry.pc.connectionState !== 'connected') continue;
      const cur = await readVideoOutbound(entry.pc);
      if (!cur) continue;
      const prev = healthPrev.get(peerId);
      healthPrev.set(peerId, {
        framesEncoded: cur.framesEncoded,
        bytesSent: cur.bytesSent,
        qualityLimitationReason: cur.qualityLimitationReason,
      });
      const verdict = assessStreamHealth(prev, cur, HEALTH_INTERVAL_MS / 1000, { playing });
      if (verdict.status === 'ok') {
        healthStrikes.set(peerId, 0);
      } else {
        healthStrikes.set(peerId, (healthStrikes.get(peerId) || 0) + 1);
        worst = verdict.status;
      }
    } catch {
      // stats are best-effort
    }
  }

  const struggling = Array.from(healthStrikes.values()).some((n) => n >= 2);
  if (!struggling) {
    // A transient hiccup must not cost quality for the rest of the movie: step back up after a calm minute
    const allOk = Array.from(healthStrikes.values()).every((n) => n === 0);
    healthGoodChecks = allOk ? healthGoodChecks + 1 : 0;
    if (state.healthDownscale > 1 && healthGoodChecks >= HEALTH_RECOVER_CHECKS) {
      healthGoodChecks = 0;
      state.healthDownscale = Math.max(1, state.healthDownscale - 0.5);
      applyStreamSenderQuality();
    }
    return;
  }
  healthGoodChecks = 0;
  healthStrikes.clear();

  if (state.healthDownscale < HEALTH_MAX_DOWNSCALE) {
    state.healthDownscale = Math.min(HEALTH_MAX_DOWNSCALE, state.healthDownscale + 0.5);
    applyStreamSenderQuality();
    showToast(
      worst === 'stalled'
        ? 'Video was freezing for your friends. Lowered the stream size to keep it smooth.'
        : 'Your upload is struggling. Lowered the stream size so friends keep a steady picture.',
      'warn',
      6000
    );
  } else {
    showWarning(
      'The video still cannot keep up. Pick "Standard (4 Mbps)" in Quality, or convert the movie to 1080p H.264/AAC .mp4 (a 4K file is too heavy for the browser to re-encode live).'
    );
  }
}

function startStreamHealthMonitor() {
  stopStreamHealthMonitor();
  healthTimer = setInterval(checkStreamHealth, HEALTH_INTERVAL_MS);
}

function stopStreamHealthMonitor() {
  clearInterval(healthTimer);
  healthTimer = null;
  healthPrev.clear();
  healthStrikes.clear();
  healthGoodChecks = 0;
  state.healthDownscale = 1;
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
        const transceiver = entry.pc.getTransceivers().find((t) => t.sender === sender);
        preferStreamingCodecs(transceiver);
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
  clearTimeout(entry.iceTimer);
  try { entry.subsChannel?.close(); } catch {}
  entry.pc.close();
  state.streamPeers.delete(peerId);
  healthPrev.delete(peerId);
  healthStrikes.delete(peerId);
}

function closeAllStreamPeers() {
  for (const peerId of Array.from(state.streamPeers.keys())) {
    closeStreamPeer(peerId);
  }
}

async function handleWebRtcSignal({ fromId, channel, data }) {
  if (!data) return;

  // A viewer whose picture froze asks for a fresh video link: rebuild this viewer's peer from scratch
  if (channel === 'stream' && data.resync) {
    if (isHost() && state.hostStream && state.participants.has(fromId)) {
      closeStreamPeer(fromId);
      attachHostStreamToPeer(fromId);
    }
    return;
  }
  // The host only ever starts stream links itself; a stray signal must not conjure an empty peer
  if (channel === 'stream' && isHost() && !state.streamPeers.has(fromId)) return;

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
      entry.descVersion = (entry.descVersion || 0) + 1;
      await pc.setRemoteDescription(description);
      entry.isSettingRemoteAnswerPending = false;

      // Flush any queued ICE candidates
      while (entry.pendingCandidates.length > 0) {
        const queued = entry.pendingCandidates.shift();
        await pc.addIceCandidate(queued).catch(() => {});
      }

      if (description.type === 'offer') {
        const answer = await pc.createAnswer();
        answer.sdp = isVoice ? tuneVoiceSdp(answer.sdp) : tuneStreamSdp(answer.sdp);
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
  clearSubtitles({ announce: true });
  stopStreamHealthMonitor();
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
  clearFileStreamMarker();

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
  setPlayIcon('play');

  closeAllStreamPeers();
  updateRoleUI();

  if (notify && isHost()) {
    state.socket?.emit('stream-status', { active: false });
  }
}

// If the tab dies while streaming a file there is no event to catch, so leave a marker that a normal
// unload clears. Finding it on the next load means the last file stream crashed the page.
const FILE_STREAM_MARKER = 'movieGang.fileStreaming';

function markFileStreaming(fileName = '1') {
  try { sessionStorage.setItem(FILE_STREAM_MARKER, String(fileName || '1')); } catch {}
}

function clearFileStreamMarker() {
  try { sessionStorage.removeItem(FILE_STREAM_MARKER); } catch {}
}

window.addEventListener('pagehide', clearFileStreamMarker);

async function startHostMovieFile(file) {
  if (!isHost() || !file) return;
  stopHostStream({ notify: false });
  hideWarning();
  markFileStreaming(file.name);

  const risk = inspectMovieFileRisk(file.name);
  if (risk.warningText) {
    showWarning(risk.warningText, { copyText: risk.ffmpegCommand });
  }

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
    showWarning(
      'This video format could not be decoded by your browser. Play it in VLC with "Share Screen / Tab", or convert it with the command below:',
      { copyText: risk.ffmpegCommand }
    );
    stopHostStream({ notify: true });
    return;
  });

  if (state.sourceMode !== 'file') return;

  if (!movieVideo.videoWidth || !movieVideo.videoHeight) {
    showWarning(
      'This file has no decodable video frames for the browser (common with x265/HEVC .mkv). Play it in VLC with "Share Screen / Tab" or convert it below:',
      { copyText: risk.ffmpegCommand }
    );
    stopHostStream({ notify: true });
    return;
  }

  // Start playback before captureStream so Chromium allocates valid frames first
  await movieVideo.play().catch(() => {});

  const dest = ensureHostAudioGraph();
  const captured = captureVideoSafely(movieVideo, 30);
  if (!captured) {
    showWarning('Your browser does not support video captureStream(). Please use Chrome, Edge, or Firefox.');
    stopHostStream({ notify: true });
    return;
  }

  const videoTrack = captured.getVideoTracks()[0];
  if (!videoTrack) {
    showWarning('Could not capture a video track from this file. Use VLC + "Share Screen / Tab" or convert to .mp4 below:', {
      copyText: risk.ffmpegCommand,
    });
    stopHostStream({ notify: true });
    return;
  }

  if (dest) {
    // Avoid keeping a second competing captureStream audio track alive alongside remoteAudioDest
    captured.getAudioTracks().forEach((t) => t.stop());
  }
  const audioTrack = dest ? dest.stream.getAudioTracks()[0] : captured.getAudioTracks()[0];

  if (videoTrack && 'contentHint' in videoTrack) videoTrack.contentHint = 'motion';
  if (audioTrack && 'contentHint' in audioTrack) audioTrack.contentHint = 'music';

  const tracks = [videoTrack];
  if (audioTrack) tracks.push(audioTrack);
  state.hostStream = new MediaStream(tracks);

  durationLabel.textContent = formatTime(movieVideo.duration);
  seekSlider.max = String(movieVideo.duration || 100);

  setPlayIcon(movieVideo.paused ? 'play' : 'pause');

  broadcastHostStreamToAllViewers();
  startStreamHealthMonitor();
  emitPlaybackSync(true);

  state.syncTimer = setInterval(() => {
    if (isHost() && state.sourceMode === 'file') {
      emitPlaybackSync(false);
    }
  }, 1000);

  startHostAudioWatchdog(file);
}

function ffmpegFixCommand(fileName) {
  return buildFfmpegFixCommand(fileName, {
    reencodeVideo: inspectMovieFileRisk(fileName).isHevc,
  });
}

/**
 * Listens to the movie's audio for several seconds of actual playback (a single instant sample
 * false-alarms on quiet intros) and explains why there is no sound.
 */
function startHostAudioWatchdog(file) {
  stopHostAudioWatchdog();
  const analyser = state.hostAudioAnalyser;
  if (!analyser) return;
  const buf = new Uint8Array(analyser.fftSize);
  const TICK_MS = 250;
  const LISTEN_MS = 8000;
  let playedMs = 0;
  let resumedOnce = false;

  state.silentCheckTimer = setInterval(() => {
    if (state.sourceMode !== 'file') return stopHostAudioWatchdog();
    if (movieVideo.paused || movieVideo.ended) return;

    analyser.getByteTimeDomainData(buf);
    if (computeRmsDb(buf) > -80) {
      stopHostAudioWatchdog(); // audio is flowing: all good
      return;
    }

    playedMs += TICK_MS;
    if (playedMs < LISTEN_MS) return;

    // Heard nothing for 8 s of playback. Work out why.
    if (state.audioCtx && state.audioCtx.state !== 'running' && !resumedOnce) {
      resumedOnce = true;
      playedMs = LISTEN_MS - 3000; // give it 3 more seconds after resuming
      state.audioCtx.resume().catch(() => {});
      showWarning('Sound is blocked by the browser. Click anywhere on the page to enable it.');
      return;
    }

    stopHostAudioWatchdog();
    const decoded = movieVideo.webkitAudioDecodedByteCount; // Chrome/Edge: 0 => audio track can't be decoded
    const command = ffmpegFixCommand(file.name);
    if (decoded === 0) {
      showWarning(
        `No sound: this file's audio format (usually Dolby DD+/AC3/DTS) can't be decoded by browsers. Fix it in seconds without re-encoding the video: convert the audio to AAC with the command below, then load the new .mp4. (Chrome on Mac can't share system audio, so converting is the reliable fix.)`,
        { copyText: command }
      );
    } else {
      showWarning(
        'No sound detected for the last few seconds. If the movie should be playing audio, its audio track may be missing or unsupported. Converting the audio to AAC usually fixes it.',
        { copyText: command }
      );
    }
  }, TICK_MS);
}

function stopHostAudioWatchdog() {
  if (state.silentCheckTimer) {
    clearInterval(state.silentCheckTimer);
    clearTimeout(state.silentCheckTimer);
    state.silentCheckTimer = null;
  }
}

async function startHostTabShare() {
  if (!isHost()) return;
  try {
    const displayStream = await navigator.mediaDevices.getDisplayMedia(buildDisplayMediaOptions());

    stopHostStream({ notify: false });
    hideWarning();

    // Sharing a window/screen with computer sound would also capture your friends' voices coming out
    // of your speakers and send them straight back to them (an echo). Keep that audio only when it is
    // a single tab, or the browser confirms it filtered this page's own audio out.
    const firstAudio = displayStream.getAudioTracks()[0];
    const verdict = evaluateDisplayAudio(
      displayStream.getVideoTracks()[0]?.getSettings?.(),
      firstAudio?.getSettings?.()
    );
    if (firstAudio && !verdict.keep) {
      displayStream.getAudioTracks().forEach((track) => {
        track.stop();
        displayStream.removeTrack(track);
      });
    }

    state.hostDisplayStream = displayStream;
    state.hostStream = displayStream;
    state.sourceMode = 'tab';
    state.movieTitle = 'Shared Tab / Screen';
    state.streamActive = true;

    const audioTracks = displayStream.getAudioTracks();
    if (audioTracks[0] && 'contentHint' in audioTracks[0]) {
      audioTracks[0].contentHint = 'music';
    }
    if (verdict.reason === 'unfiltered') {
      showWarning(
        "Movie sound was NOT shared, to stop your friends hearing their own voice echoed back. Your browser can't filter their voices out of a whole-screen or window share. To share sound: use \"Share Screen / Tab\", pick the \"Chrome Tab\" pane and tick \"Share tab audio\" (or update Chrome/Brave to the latest version)."
      );
    } else if (audioTracks.length === 0) {
      showWarning(
        'No audio was shared! Stop and re-share while making sure "Share tab audio" is checked in the popup (pick the "Chrome Tab" pane).'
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
    startStreamHealthMonitor();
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
  if (!name) {
    lobbyError.textContent = 'Please enter your name first.';
    lobbyError.hidden = false;
    nameInput.focus();
    return;
  }
  if (!roomId) {
    lobbyError.textContent = 'Enter a room code or paste an invite link, or tap "Start a New Party".';
    lobbyError.hidden = false;
    roomInput.focus();
    return;
  }

  setJoining(true, 'Joining...');

  // User gesture unlock for Web Audio
  ensureAudioContext();

  let socket;
  try {
    // Load ICE servers BEFORE creating the transport. The transport can fire 'connect' on the very
    // next tick, so nothing may be awaited between creating it and attaching its handlers.
    await loadIceServers();
    socket = await createAutoTransport();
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
  socket.on('participant-typing', handleParticipantTyping);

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
        rememberRoom(res.roomId);
        resetViewerRecovery();
        applyConnectionState('online');
        acquireWakeLock();
        checkRelayInBackground();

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
        resetChatState();
        (res.chatHistory || []).forEach((m) => appendChatMessage(m, { silent: true }));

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
    if (typingMap.delete(participantId)) renderTypingIndicator();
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
      resetViewerRecovery();
      clearSubtitles();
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
      resetViewerRecovery();
      clearSubtitles();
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
    setPlayIcon(mediaState.paused ? 'paused' : 'playing');
  } else {
    currentTimeLabel.textContent = 'LIVE';
    durationLabel.textContent = 'LIVE';
    setPlayIcon('live');
  }
}

function leaveParty() {
  stopHostStream({ notify: false });
  pttHeld = false;
  pttPrev = false;
  pttStartPromise = null;
  stopMicSpeakingDetector();
  state.localSpeaking = false;
  stopTyping();
  resetChatState();
  clearTimeout(duckHoldTimer);
  if (viewerVolTimer) {
    clearInterval(viewerVolTimer);
    viewerVolTimer = null;
  }
  blockedAudio.clear();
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
  updateMicButtonUI();

  partyView.hidden = true;
  lobbyView.hidden = false;
  setEmojiOpen(false);
  setCinema(false);
  clearSubtitles();
  resetViewerRecovery();
  ambientGlow.classList.remove('is-on');
  renderRecentRooms();
  releaseWakeLock();
  applyConnectionState(null);
  reactionLayer.innerHTML = '';
  hiddenUnread = 0;
  updateDocTitle();
  exitFullscreen();
}

/* ==================== Viewer auto-recovery (frozen picture -> rebuild the video link) ==================== */

const VIEWER_CHECK_MS = 3000;
const VIEWER_STRIKES_TO_RECOVER = 2;
let viewerPrev = null;
let viewerStrikes = 0;
let recoverAttempt = 0;
let recoverCooldownUntil = 0;
let recoverResetTimer = null;
let recoverGuardTimer = null;

async function readVideoInbound(pc) {
  const stats = await pc.getStats();
  let sample = null;
  stats.forEach((r) => {
    if (r.type === 'inbound-rtp' && r.kind === 'video') sample = r;
  });
  return sample;
}

async function checkViewerStream() {
  const entry = state.hostId ? state.streamPeers.get(state.hostId) : null;
  const rms = state.remoteMediaState;
  // Only judge "no frames" while frames are genuinely expected: a paused movie or a still screen share
  // legitimately sends (almost) nothing, and a hidden tab is throttled by the browser
  const expectFrames = Boolean(
    !isHost() &&
      entry &&
      state.streamActive &&
      state.viewerVideoReady &&
      !document.hidden &&
      rms?.sourceMode === 'file' &&
      !rms.paused &&
      entry.pc.connectionState === 'connected'
  );
  if (!expectFrames) {
    viewerPrev = null;
    viewerStrikes = 0;
    return;
  }

  let cur;
  try {
    cur = await readVideoInbound(entry.pc);
  } catch {
    return;
  }
  if (!cur) return;
  const sample = { framesDecoded: cur.framesDecoded || 0, bytesReceived: cur.bytesReceived || 0 };
  const prev = viewerPrev;
  viewerPrev = sample;

  const verdict = assessViewerStream(prev, sample, VIEWER_CHECK_MS / 1000, { expectFrames: true });
  if (verdict.status === 'ok') {
    viewerStrikes = 0;
    return;
  }
  viewerStrikes += 1;
  if (viewerStrikes >= VIEWER_STRIKES_TO_RECOVER) recoverViewerStream(verdict.reason || 'frozen');
}

/** Tear the video link down and ask the host for a fresh one. Backs off so it can never spam the host. */
function recoverViewerStream(reason) {
  if (isHost() || !state.hostId || !state.streamActive || !state.socket) return;
  const now = Date.now();
  if (now < recoverCooldownUntil) return;
  recoverCooldownUntil = now + recoveryBackoffMs(recoverAttempt);
  recoverAttempt += 1;
  console.warn(`[recovery] video link ${reason}; asking the host for a fresh one (attempt ${recoverAttempt})`);

  viewerPrev = null;
  viewerStrikes = 0;
  state.videoRecovering = true;
  state.viewerVideoReady = false;
  state.streamConnectFailed = false;
  closeStreamPeer(state.hostId);
  state.viewerRemoteStream = null;
  movieVideo.srcObject = null;
  updateWaitingVisibility();

  state.socket.emit('webrtc-signal', { targetId: state.hostId, channel: 'stream', data: { resync: true } });

  // If the new link never produces a picture, stop saying "reconnecting" forever
  clearTimeout(recoverGuardTimer);
  recoverGuardTimer = setTimeout(() => {
    if (!state.videoRecovering || state.viewerVideoReady) return;
    state.videoRecovering = false;
    state.streamConnectFailed = true;
    updateWaitingVisibility();
  }, 20000);
}

/** The picture is flowing again after a recovery. */
function noteViewerRecovered() {
  if (!state.videoRecovering) return;
  state.videoRecovering = false;
  clearTimeout(recoverGuardTimer);
  showToast('Video reconnected.', 'success', 2200);
  // A calm minute forgives past hiccups, so the next one is handled quickly again
  clearTimeout(recoverResetTimer);
  recoverResetTimer = setTimeout(() => {
    recoverAttempt = 0;
  }, 60000);
}

function resetViewerRecovery() {
  viewerPrev = null;
  viewerStrikes = 0;
  recoverAttempt = 0;
  recoverCooldownUntil = 0;
  state.videoRecovering = false;
  clearTimeout(recoverGuardTimer);
  clearTimeout(recoverResetTimer);
}

/* ==================== Subtitles (host loads a file, viewers get the current line as text) ==================== */

function formatSubOffset(seconds) {
  const abs = Math.abs(seconds).toFixed(1);
  return `${seconds < 0 ? '-' : '+'}${abs}s`;
}

function renderSubtitle(text) {
  const show = Boolean(text) && state.subVisible;
  subtitleLayer.textContent = show ? text : ''; // textContent: the text is untrusted
  subtitleLayer.hidden = !show;
}

function updateSubtitleUI() {
  const host = isHost();
  const hasTrack = host ? state.subCues.length > 0 : state.subsAvailable;
  subtitleBtn.disabled = !(host && state.streamActive && state.sourceMode === 'file');
  subtitleBtn.hidden = !host;
  subOffsetGroup.hidden = !(host && state.subCues.length > 0);
  subOffsetLabel.textContent = formatSubOffset(state.subOffset);
  ccBtn.hidden = !hasTrack;
  ccBtn.classList.toggle('active', state.subVisible);
  ccBtn.setAttribute('aria-pressed', String(state.subVisible));
  ccBtn.title = hasTrack
    ? `${state.subVisible ? 'Hide' : 'Show'} subtitles${state.subName ? ` (${state.subName})` : ''} (S)`
    : 'Subtitles (S)';
  renderSubtitle(state.subLastText);
}

function broadcastSub(message) {
  const payload = encodeSubMessage(message);
  for (const entry of state.streamPeers.values()) {
    if (entry.subsChannel?.readyState === 'open') {
      try { entry.subsChannel.send(payload); } catch {}
    }
  }
}

/** A viewer who joins late (or reconnects) gets the track announcement and the current line. */
function sendSubSnapshot(entry) {
  if (!isHost() || !state.subCues.length || entry.subsChannel?.readyState !== 'open') return;
  try {
    entry.subsChannel.send(encodeSubMessage({ t: 'subs', name: state.subName }));
    entry.subsChannel.send(encodeSubMessage({ t: 'cue', text: state.subLastText || '' }));
  } catch {}
}

function handleSubMessage(msg) {
  if (!msg || isHost()) return;
  if (msg.t === 'subs') {
    state.subsAvailable = Boolean(msg.name);
    state.subName = msg.name;
    if (!state.subsAvailable) state.subLastText = '';
    if (state.subsAvailable) showToast(`Subtitles available: ${msg.name}. Press S to show or hide.`, 'info', 3500);
  } else if (msg.t === 'cue') {
    state.subLastText = msg.text;
  }
  updateSubtitleUI();
}

function tickSubtitles(force = false) {
  if (!isHost() || !state.subCues.length) return;
  const text = activeSubtitleText(state.subCues, (movieVideo.currentTime || 0) - state.subOffset);
  if (!force && text === state.subLastText) return;
  state.subLastText = text;
  renderSubtitle(text);
  broadcastSub({ t: 'cue', text });
}

async function loadSubtitleFile(file) {
  if (!isHost() || !file) return;
  if (file.size > MAX_SUBTITLE_BYTES) {
    showToast('That subtitle file is too big (max 3 MB). Is it really an .srt or .vtt?', 'error', 5000);
    return;
  }
  try {
    const cues = parseSubtitles(decodeSubtitleBuffer(await file.arrayBuffer()));
    if (!cues.length) {
      showToast('No subtitles found in that file. Use an .srt or .vtt file.', 'error', 5000);
      return;
    }
    state.subCues = cues;
    state.subName = file.name.slice(0, 80);
    state.subOffset = 0;
    state.subLastText = '';
    clearInterval(state.subTimer);
    state.subTimer = setInterval(tickSubtitles, 250);
    broadcastSub({ t: 'subs', name: state.subName });
    tickSubtitles(true);
    updateSubtitleUI();
    showToast(`Subtitles loaded (${cues.length} lines). Everyone can toggle them with CC.`, 'success', 3500);
  } catch {
    showToast("Couldn't read that subtitle file.", 'error', 4000);
  }
}

function clearSubtitles({ announce = false } = {}) {
  const hadTrack = state.subCues.length > 0;
  clearInterval(state.subTimer);
  state.subTimer = null;
  state.subCues = [];
  state.subName = '';
  state.subOffset = 0;
  state.subLastText = '';
  state.subsAvailable = false;
  if (announce && hadTrack) {
    broadcastSub({ t: 'cue', text: '' });
    broadcastSub({ t: 'subs', name: '' });
  }
  updateSubtitleUI();
}

function nudgeSubOffset(delta) {
  if (!isHost() || !state.subCues.length) return;
  state.subOffset = Math.max(-60, Math.min(60, Math.round((state.subOffset + delta) * 10) / 10));
  subOffsetLabel.textContent = formatSubOffset(state.subOffset);
  tickSubtitles(true);
}

function toggleSubtitles() {
  const hasTrack = isHost() ? state.subCues.length > 0 : state.subsAvailable;
  if (!hasTrack) return;
  state.subVisible = !state.subVisible;
  savePrefs();
  updateSubtitleUI();
}

/* ==================== Cinema mode + ambient glow ==================== */

function setCinema(on) {
  state.cinema = Boolean(on) && !partyView.hidden;
  document.body.classList.toggle('cinema', state.cinema);
  cinemaBtn.classList.toggle('active', state.cinema);
  cinemaBtn.setAttribute('aria-pressed', String(state.cinema));
  setIcon(cinemaBtn, 'cinema', state.cinema ? 'Exit Cinema' : 'Cinema', {
    title: state.cinema ? 'Leave cinema mode (T or Esc)' : 'Cinema mode: hide everything but the picture (T)',
  });
  bumpControlsActivity();
}

const glowCanvas = document.createElement('canvas');
glowCanvas.width = 32;
glowCanvas.height = 18;
const glowCtx = glowCanvas.getContext('2d', { willReadFrequently: true });
let glowTimer = null;
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

/** Sample the picture's left and right edges, and tint the area behind the video with them. */
function updateAmbientGlow() {
  // The host's own file playback is already heavy (it is being re-encoded), so skip it there
  const skip =
    !glowCtx ||
    document.hidden ||
    reducedMotion.matches ||
    partyView.hidden ||
    (isHost() && state.sourceMode === 'file') ||
    !(movieVideo.videoWidth > 0) ||
    movieVideo.paused;
  if (skip) return;
  try {
    glowCtx.drawImage(movieVideo, 0, 0, glowCanvas.width, glowCanvas.height);
    const { data } = glowCtx.getImageData(0, 0, glowCanvas.width, glowCanvas.height);
    const half = glowCanvas.width / 2;
    ambientGlow.style.setProperty('--glow-left', toAmbientCss(averageRgb(data, glowCanvas.width, 0, half)));
    ambientGlow.style.setProperty('--glow-right', toAmbientCss(averageRgb(data, glowCanvas.width, half, glowCanvas.width)));
    ambientGlow.classList.add('is-on');
  } catch {
    // A frame that cannot be read just keeps the previous colour
  }
}

function startAmbientGlow() {
  clearInterval(glowTimer);
  glowTimer = setInterval(updateAmbientGlow, 600);
}

/* ==================== Lobby: recent parties ==================== */

const RECENT_ROOMS_KEY = 'movieGang.recentRooms.v1';

function loadRecentRooms() {
  try {
    return addRecentRoom(JSON.parse(localStorage.getItem(RECENT_ROOMS_KEY)), '');
  } catch {
    return [];
  }
}

function rememberRoom(roomId) {
  try {
    localStorage.setItem(RECENT_ROOMS_KEY, JSON.stringify(addRecentRoom(loadRecentRooms(), roomId)));
  } catch {
    // Storage unavailable: the shortcut just won't be remembered
  }
}

function renderRecentRooms() {
  const rooms = loadRecentRooms();
  recentRooms.hidden = rooms.length === 0;
  recentRoomsList.replaceChildren(
    ...rooms.map((r) => {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'recent-chip';
      const code = document.createElement('strong');
      code.textContent = r.id;
      const ago = document.createElement('span');
      ago.textContent = timeAgoLabel(r.at);
      chip.append(code, ago);
      chip.title = `Rejoin room ${r.id}`;
      chip.addEventListener('click', () => {
        roomInput.value = r.id;
        joiningVia = 'join';
        if (nameInput.value.trim()) joinForm.requestSubmit();
        else nameInput.focus();
      });
      return chip;
    })
  );
}

/* ==================== Icons on controls ==================== */

function setPlayIcon(kind) {
  const map = {
    play: ['play', 'Play', 'Play (Space or K)'],
    pause: ['pause', 'Pause', 'Pause (Space or K)'],
    playing: ['play', 'Playing', 'The host is playing the movie'],
    paused: ['pause', 'Paused', 'The host paused the movie'],
    live: ['live', 'Live', 'Live stream from the host'],
  };
  const [icon, label, title] = map[kind] || map.play;
  setIcon(playPauseBtn, icon, label, { title });
}

function updateAutoDuckBtn() {
  setIcon(autoDuckBtn, 'duck', state.autoDuck ? 'Auto-Duck: On' : 'Auto-Duck: Off', {
    title: state.autoDuck
      ? 'Auto-duck ON: movie gets quieter while someone talks (click to turn off)'
      : 'Auto-duck OFF: movie volume stays the same while people talk (click to turn on)',
  });
}

function updateFitBtn(isCover) {
  setIcon(fitModeBtn, isCover ? 'fitCover' : 'fitContain', isCover ? 'Fit: Zoom' : 'Fit: Full', {
    title: isCover ? 'Zoomed to fill the screen (click to show the whole picture)' : 'Whole picture shown (click to zoom and fill)',
  });
}

function decorateControls() {
  setPlayIcon('play');
  setIcon(back10Btn, 'back10', 'Back 10 seconds', { title: 'Back 10s (← or J)' });
  setIcon(fwd10Btn, 'fwd10', 'Forward 10 seconds', { title: 'Forward 10s (→ or L)' });
  setIcon(emojiBtn, 'smile', 'Reactions', { title: 'Send a reaction (E)' });
  setIcon(chatToggleBtn, 'chat', 'Chat', { title: 'Show / hide chat (C)' });
  setIcon(ccBtn, 'captions', 'Subtitles', { title: 'Subtitles (S)' });
  setIcon(cinemaBtn, 'cinema', 'Cinema', { title: 'Cinema mode: hide everything but the picture (T)' });
  setIcon(subtitleBtn, 'captions', 'Subtitles', { text: 'Subtitles', title: 'Load an .srt or .vtt subtitle file (everyone sees it)' });
  setIcon(subOffsetMinusBtn, 'minus', 'Show subtitles 0.5 seconds earlier', { title: 'Show subtitles 0.5s earlier' });
  setIcon(subOffsetPlusBtn, 'plus', 'Show subtitles 0.5 seconds later', { title: 'Show subtitles 0.5s later' });
  setIcon(subtitleRemoveBtn, 'trash', 'Remove subtitles', { title: 'Remove subtitles' });
  setIcon(fullscreenBtn, 'fullscreen', 'Fullscreen', { title: 'Fullscreen (F)' });
  setIcon(closeChatBtn, 'close', 'Hide chat', { title: 'Hide chat (C)' });
  setIcon(leaveBtn, 'leave', 'Leave party', { text: 'Leave' });
  setIcon(claimHostBtn, 'crown', 'Take Host', { text: 'Take Host', title: 'Take host controls (you have the movie file)' });
  setIcon(pickFileBtn, 'film', 'Stream Video File', { text: 'Stream Video File' });
  setIcon(shareTabBtn, 'monitor', 'Share Screen / Tab (Audio)', { text: 'Share Screen / Tab' });
  setIcon(stopStreamBtn, 'stop', 'Stop Stream', { text: 'Stop' });
  setIcon(copyInviteBtn, canNativeShare ? 'share' : 'link', canNativeShare ? 'Share Invite' : 'Copy Invite', { text: 'Invite' });
  const voiceLabel = document.querySelector('.slider-group .slider-label');
  if (voiceLabel) {
    voiceLabel.replaceChildren(createIcon('headphones'));
    voiceLabel.title = "Friends' voice volume";
  }
  updateAutoDuckBtn();
  updateFitBtn(videoViewport.classList.contains('fit-cover'));
  updateMicButtonUI();
  applyEffectiveMovieVolume();
}

/* ==================== Event Listeners ==================== */

// "Start a New Party": the room code is generated for you, nothing to type
createPartyBtn.addEventListener('click', () => {
  if (!nameInput.value.trim()) {
    lobbyError.textContent = 'Please enter your name first.';
    lobbyError.hidden = false;
    nameInput.focus();
    return;
  }
  roomInput.value = generateRoomCode();
  joiningVia = 'create';
  joinForm.requestSubmit();
});
joinBtn.addEventListener('click', () => {
  joiningVia = 'join';
});
roomInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') joiningVia = 'join';
});

joinForm.addEventListener('submit', joinParty);

const canNativeShare = typeof navigator.share === 'function' && window.matchMedia('(pointer: coarse)').matches;
setIcon(copyInviteBtn, canNativeShare ? 'share' : 'link', canNativeShare ? 'Share Invite' : 'Copy Invite', { text: 'Invite' });

copyInviteBtn.addEventListener('click', async () => {
  const url = new URL(window.location.href);
  url.search = '';
  url.hash = '';
  url.searchParams.set('room', state.roomId);
  const inviteUrl = url.toString();

  if (canNativeShare) {
    try {
      await navigator.share({
        title: 'DDfans watch party',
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

subtitleBtn.addEventListener('click', () => subtitleFileInput.click());
subtitleFileInput.addEventListener('change', (e) => {
  const file = e.target.files?.[0];
  if (file) loadSubtitleFile(file);
  subtitleFileInput.value = '';
});
subOffsetMinusBtn.addEventListener('click', () => nudgeSubOffset(-0.5));
subOffsetPlusBtn.addEventListener('click', () => nudgeSubOffset(0.5));
subtitleRemoveBtn.addEventListener('click', () => clearSubtitles({ announce: true }));
ccBtn.addEventListener('click', toggleSubtitles);
cinemaBtn.addEventListener('click', () => setCinema(!state.cinema));
movieVideo.addEventListener('seeked', () => tickSubtitles());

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

// Viewer: the picture is only "ready" once frames actually play
function markViewerVideoReadyIfPlaying() {
  if (isHost() || !state.viewerRemoteStream) return;
  const hasVideoTrack = state.viewerRemoteStream.getVideoTracks().length > 0;
  if (hasVideoTrack && !(movieVideo.videoWidth > 0)) return;
  state.viewerVideoReady = true;
  state.streamConnectFailed = false;
  noteViewerRecovered();
  updateWaitingVisibility();
}
movieVideo.addEventListener('playing', markViewerVideoReadyIfPlaying);
movieVideo.addEventListener('loadeddata', markViewerVideoReadyIfPlaying);
movieVideo.addEventListener('resize', markViewerVideoReadyIfPlaying);

copyFfmpegBtn.addEventListener('click', async () => {
  const text = copyFfmpegBtn.dataset.copy || '';
  try {
    await navigator.clipboard.writeText(text);
    showToast('Command copied. Paste it into Terminal / Command Prompt, then load the new .mp4.', 'success', 5000);
  } catch {
    window.prompt('Copy this command:', text);
  }
});

movieVideo.addEventListener('play', () => {
  if (isHost() && state.sourceMode === 'file') {
    setPlayIcon('pause');
    emitPlaybackSync(false);
  }
});

movieVideo.addEventListener('pause', () => {
  if (isHost() && state.sourceMode === 'file') {
    setPlayIcon('play');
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
  updateAutoDuckBtn();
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
  updateFitBtn(isCover);
});

// Chat
chatForm.addEventListener('submit', (e) => {
  e.preventDefault();
  stopTyping();
  if (sendChatMessage(chatInput.value)) chatInput.value = '';
});
chatInput.addEventListener('input', onChatInput);
chatInput.addEventListener('blur', stopTyping);
chatSoundBtn.addEventListener('click', () => {
  state.chatSound = !state.chatSound;
  updateChatSoundBtn();
  savePrefs();
  if (state.chatSound) {
    ensureAudioContext();
    playChatBlip();
  }
});

micDeviceSelect.addEventListener('change', () => {
  if (micDeviceSelect.value) switchMicDevice(micDeviceSelect.value);
});

chatToggleBtn.addEventListener('click', () => setChatOpen(!state.chatOpen));

// Reaction picker: opens from the smiley, closes on outside tap, Escape, or after picking (phones)
emojiBtn.addEventListener('click', () => setEmojiOpen(!state.emojiOpen));
document.addEventListener('pointerdown', (e) => {
  if (!state.emojiOpen) return;
  if (emojiPanel.contains(e.target) || emojiBtn.contains(e.target)) return;
  setEmojiOpen(false);
});
window.addEventListener('resize', () => {
  if (state.emojiOpen) positionEmojiPanel();
});
closeChatBtn.addEventListener('click', () => setChatOpen(false));

// Fullscreen + Auto-Hide Idle Controls
const isPhoneLayout = () => window.matchMedia('(max-width: 900px)').matches;
let chatWasOpenBeforeFs = null;

function isFullscreenActive() {
  return Boolean(
    document.fullscreenElement || document.webkitFullscreenElement || playerStage.classList.contains('pseudo-fs')
  );
}

/** One place that reflects fullscreen state (real or in-page) into the UI. */
function syncFullscreenUI() {
  const active = isFullscreenActive();
  playerStage.classList.toggle('is-fs', active);
  document.body.classList.toggle('fs-lock', active);
  setIcon(fullscreenBtn, active ? 'fullscreenExit' : 'fullscreen', active ? 'Exit Full' : 'Fullscreen', {
    title: active ? 'Exit fullscreen (F)' : 'Fullscreen (F)',
  });

  if (active) {
    // On a phone the chat panel would cover the picture: tuck it away, bring it back on exit
    if (chatWasOpenBeforeFs === null && isPhoneLayout()) {
      chatWasOpenBeforeFs = state.chatOpen;
      setChatOpen(false);
    }
    if (window.matchMedia('(pointer: coarse)').matches) {
      screen.orientation?.lock?.('landscape')?.catch?.(() => {});
    }
  } else {
    if (chatWasOpenBeforeFs !== null) {
      setChatOpen(chatWasOpenBeforeFs);
      chatWasOpenBeforeFs = null;
    }
    try { screen.orientation?.unlock?.(); } catch {}
  }
  bumpControlsActivity();
}

async function enterFullscreen() {
  const req = playerStage.requestFullscreen || playerStage.webkitRequestFullscreen;
  if (req) {
    try {
      await req.call(playerStage);
      return;
    } catch {
      // fall through to the in-page version
    }
  }
  // iPhone Safari cannot fullscreen an element, so fill the screen from inside the page
  playerStage.classList.add('pseudo-fs');
  syncFullscreenUI();
}

function exitFullscreen() {
  if (document.fullscreenElement || document.webkitFullscreenElement) {
    try {
      (document.exitFullscreen || document.webkitExitFullscreen)?.call(document)?.catch?.(() => {});
    } catch {}
  }
  if (playerStage.classList.contains('pseudo-fs')) {
    playerStage.classList.remove('pseudo-fs');
    syncFullscreenUI();
  }
}

function toggleFullscreen() {
  if (isFullscreenActive()) exitFullscreen();
  else enterFullscreen();
}

fullscreenBtn.addEventListener('click', toggleFullscreen);
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (state.emojiOpen) {
    setEmojiOpen(false);
    return;
  }
  if (playerStage.classList.contains('pseudo-fs')) exitFullscreen();
  else if (state.cinema) setCinema(false);
});

function bumpControlsActivity() {
  playerStage.classList.remove('controls-idle');
  if (state.idleTimer) clearTimeout(state.idleTimer);
  const isFs = isFullscreenActive();
  if (isFs || state.streamActive) {
    state.idleTimer = setTimeout(() => {
      if (document.activeElement !== chatInput && state.streamActive && !state.emojiOpen) {
        playerStage.classList.add('controls-idle');
      }
    }, 3500);
  }
}

playerStage.addEventListener('mousemove', bumpControlsActivity);
playerStage.addEventListener('touchstart', bumpControlsActivity, { passive: true });
playerStage.addEventListener('keydown', bumpControlsActivity);
document.addEventListener('fullscreenchange', syncFullscreenUI);
document.addEventListener('webkitfullscreenchange', syncFullscreenUI);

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
  } else if (key === 'v') {
    e.preventDefault();
    if (!e.repeat) pttStart();
  } else if (key === 'c') {
    setChatOpen(!state.chatOpen);
  } else if (key === 'e') {
    setEmojiOpen(!state.emojiOpen);
  } else if (key === 'f') {
    toggleFullscreen();
  } else if (key === 's') {
    toggleSubtitles();
  } else if (key === 't') {
    setCinema(!state.cinema);
  }
});

document.addEventListener('keyup', (e) => {
  if (e.key.toLowerCase() === 'v') pttEnd();
});
window.addEventListener('blur', pttEnd);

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
let hiddenSince = 0;
window.addEventListener('offline', () => {
  if (state.socket) applyConnectionState('offline');
});
window.addEventListener('online', () => {
  if (state.socket && lastConnKind === 'offline') applyConnectionState('reconnecting');
});
document.addEventListener('visibilitychange', () => {
  lastHiddenAt = Date.now();
  viewerPrev = null; // frame counters are meaningless across a throttled period
  viewerStrikes = 0;

  if (document.hidden) {
    pttEnd();
    hiddenSince = Date.now();
  } else {
    hiddenUnread = 0;
    // The wake lock is released whenever the page is hidden, so take it again
    if (!partyView.hidden) acquireWakeLock();
    // Streaming a file re-encodes it inside this tab, and browsers throttle hidden tabs: friends see stutter
    if (isHost() && state.streamActive && state.sourceMode === 'file' && Date.now() - hiddenSince > 3000) {
      showToast(
        'This tab was in the background, which can make the movie stutter for your friends. Keep it in front while streaming a file.',
        'warn',
        6000
      );
    }
  }
  updateDocTitle(); // while hidden, the tab title itself tells the host to come back
});

// Screen capture isn't available on most phones: hide the button instead of failing silently
if (!navigator.mediaDevices?.getDisplayMedia) {
  shareTabBtn.hidden = true;
}

buildEmojiPanel();

decorateControls();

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
  updateAutoDuckBtn();
}
if (typeof prefs.micDeviceId === 'string') state.micDeviceId = prefs.micDeviceId;
if (typeof prefs.chatSound === 'boolean') state.chatSound = prefs.chatSound;
if (typeof prefs.subs === 'boolean') state.subVisible = prefs.subs;
updateChatSoundBtn();
updateSubtitleUI();
renderRecentRooms();
setInterval(checkViewerStream, VIEWER_CHECK_MS);
startAmbientGlow();
autoDuckBtn.setAttribute('aria-pressed', String(state.autoDuck));
micToggleBtn.setAttribute('aria-pressed', 'false');

// The last page load died while streaming a file (the marker is cleared on any normal unload)
try {
  const crashedFile = sessionStorage.getItem(FILE_STREAM_MARKER);
  if (crashedFile) {
    clearFileStreamMarker();
    const label = crashedFile === '1' ? 'that video file' : `"${crashedFile}"`;
    lobbyError.textContent =
      `The tab crashed while streaming ${label} (common with x265/HEVC .mkv files in Chrome/Brave). ` +
      'To watch without crashing, open the movie in VLC and click "Share Screen / Tab", or convert it to H.264/AAC .mp4 first.';
    lobbyError.hidden = false;
  }
} catch {
  // sessionStorage unavailable
}

// Initial room from an invite link; otherwise the field stays empty (Start a New Party makes one)
const params = new URLSearchParams(window.location.search);
const presetRoom = parseRoomInput(params.get('room') || '');
if (presetRoom) {
  roomInput.value = presetRoom;
  joinForm.classList.add('has-invite');
  inviteBanner.textContent = `You're invited to room ${presetRoom}. Enter your name and tap Join!`;
  inviteBanner.hidden = false;
}
