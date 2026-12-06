// Optional override for the STUN/TURN servers used for peer-to-peer video and voice.
//
// You normally do NOT need to edit this file. Relay (TURN) servers are best configured on the
// server so passwords never ship to the browser: set the environment variables described in the
// README (Cloudflare, Metered, or any TURN server) and the site serves them from /api/ice.
//
// Only if you must hard-code a server (this is public to everyone who opens the site):
//
// window.MG_ICE_SERVERS = [
//   { urls: 'stun:stun.l.google.com:19302' },
//   { urls: 'turn:your-turn-host:3478', username: 'USER', credential: 'PASS' },
//   { urls: 'turns:your-turn-host:443?transport=tcp', username: 'USER', credential: 'PASS' },
// ];
