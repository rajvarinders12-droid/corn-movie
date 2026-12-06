# Movie Gang — Private Watch Party

Stream a movie (or your screen) to friends in real time, with voice chat, in-movie text chat,
emoji reactions and automatic sound ducking. Friends only need a browser; only the host needs the file.

## Run it

```bash
npm install
npm start          # http://localhost:3000  (Socket.IO mode)
npm test           # unit tests (server + transports)
```

Deploying `public/` as a **static site** (Vercel / GitHub Pages) also works with no server.

## How it connects

| Mode | When | Signaling | Notes |
| --- | --- | --- | --- |
| **MQTT** (static) | Hosted as static files | Public MQTT-over-WebSocket brokers | Presence has a heartbeat, so crashed tabs are dropped and the host role moves on |
| **Socket.IO** | `npm start` / any Node host | Your own server | Rooms live in memory on the server |

In both modes the **movie and voice travel peer-to-peer over WebRTC**; the signaling layer only
carries chat, presence and connection setup.

## If friends can't connect (mobile data, strict networks)

WebRTC needs a TURN relay when direct connections are blocked. The app ships with free public
relays, which can be slow or rate-limited. For reliable results, run your own (e.g. coturn) or use a
provider's free tier, then edit [`public/ice-config.js`](public/ice-config.js):

```js
window.MG_ICE_SERVERS = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'turns:your-turn-host:443?transport=tcp', username: 'USER', credential: 'PASS' },
];
```

In Socket.IO mode you can instead set `TURN_URL`, `TURN_USERNAME` and `TURN_CREDENTIAL` as
environment variables on the server.

## Tips

- Paste a whole invite link into the room-code box; the code is extracted for you.
- Whoever owns the movie file taps **Take Host**, then **Stream Video File** or **Share Screen / Tab**.
- `.mp4` (H.264 + AAC) or `.webm` give full browser sound. For `.mkv` with AC3/DTS audio, play it
  in VLC and share your screen with system audio.
- Shortcuts: `Space`/`K` play-pause, `←`/`→` seek 10s, `M` mic, `C` chat, `F` fullscreen.
- Your name, mic choice and volume settings are remembered in this browser.

## Privacy note (static / MQTT mode)

Signaling uses **public** brokers and the room code is part of the topic name. Treat a room code
like a casual password: anyone who knows or guesses it can join the room and see its chat. For
private screenings use a long, random code, or run Socket.IO mode on your own server.
