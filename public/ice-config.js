// Optional: override the STUN/TURN servers used for peer-to-peer connections.
//
// The defaults (see DEFAULT_ICE_SERVERS in transport.js) use free public relays,
// which can be slow or rate-limited. If friends on mobile data / strict networks
// still can't connect, host your own TURN server (e.g. coturn, or a free tier from
// Metered / Twilio / Cloudflare) and uncomment below:
//
// window.MG_ICE_SERVERS = [
//   { urls: 'stun:stun.l.google.com:19302' },
//   { urls: 'turn:your-turn-host:3478', username: 'USER', credential: 'PASS' },
//   { urls: 'turns:your-turn-host:443?transport=tcp', username: 'USER', credential: 'PASS' },
// ];
