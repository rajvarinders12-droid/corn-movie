# DDfans — Private Watch Party

> **Ain't no party like DD virtual party.**

Stream a movie (or your screen) to friends in real time, with voice chat, in-movie text chat,
emoji reactions and automatic sound ducking. Friends only need a browser; only the host needs the file.

## Run it

```bash
npm install
npm start          # http://localhost:3000  (Socket.IO mode)
npm test           # unit tests (server, transports, voice/chat/network/subtitle helpers)
npm run test:e2e   # real-browser smoke test (needs Chrome; set CHROME_PATH if it isn't found)
```

GitHub Actions (`.github/workflows/ci.yml`) runs the syntax check, unit tests and the browser smoke
test on every push and pull request.

Deploying `public/` as a **static site** (Vercel / GitHub Pages) also works with no server.

## Using it

- **Start a New Party** creates a private room code for you (like `K7QM-4XR9`) and takes you straight in.
  Share the invite link; friends open it, type a name and tap **Join**.
- Whoever owns the movie file taps **Take Host**, then **Stream Video File** or **Share Screen / Tab**.
- Shortcuts: `Space`/`K` play-pause, `←`/`J` and `→`/`L` seek 10s, `M` mic, hold `V` to talk,
`C` chat, `E` reactions, `F` fullscreen, `S` subtitles, `T` cinema mode (`Esc` leaves it).
- **Subtitles**: the host taps **Subtitles** and picks an `.srt` or `.vtt` file (UTF-8 or Windows-1252).
  Viewers get only the current line as plain text and can switch it off with **CC**. The `-` / `+`
  buttons shift the timing by 0.5 s if the file is out of sync.
- **Cinema mode** hides the header and host bar, and a soft glow sampled from the picture lights the
  edges. The lobby remembers your last few rooms so you can rejoin in one tap.
- **Self-healing video**: if a viewer's picture freezes, their browser rebuilds the video link with the
  host automatically ("Reconnecting the video..."). A host whose tab is in the background gets a
  warning, because browsers throttle hidden tabs and a streamed file can stutter for everyone.
- Chat supports links, shows "X is typing", shows Sending / Not sent (with Retry), and replays recent
  history to people who join late.

## Black video or no voice for friends? You need a TURN relay

Movie and voice go **directly between devices** (WebRTC). STUN (built in) is enough when both networks
are friendly. **Mobile carrier networks and many Wi-Fi networks block direct connections**, so a *TURN
relay* is required, and relay servers need credentials. The free public relays this project used
before (Open Relay, PeerJS) **no longer respond**, so none are hard-coded any more. Without a relay the
app tells you ("No relay server is set up") and friends on strict networks will see a black screen.

Pick **one** option and set its environment variables (Vercel: *Project → Settings → Environment
Variables*, then redeploy; Node: export them before `npm start`). Secrets stay on the server; the
browser only receives short-lived credentials from `/api/ice`.

| Provider | Variables |
| --- | --- |
| Cloudflare Realtime TURN (free tier) | `CLOUDFLARE_TURN_KEY_ID`, `CLOUDFLARE_TURN_API_TOKEN` |
| Metered.ca (free tier) | `METERED_APP_NAME` (the `<name>` in `<name>.metered.live`), `METERED_API_KEY` |
| Your own server (coturn, etc.) | `TURN_URL` (comma separated ok), `TURN_USERNAME`, `TURN_CREDENTIAL` |

Open the site's `/api/ice` in a browser to check: `"relay": true` means a relay is configured.

## No sound from a movie file?

Browsers can't decode Dolby (AC3/E-AC3/DD+) or DTS audio, common in `.mkv` downloads. The host sees a
banner with a one-click command that converts only the audio (video is copied, takes seconds):

```bash
ffmpeg -i "movie.mkv" -map 0:v:0 -map 0:a:0 -c:v copy -c:a aac -b:a 192k -movflags +faststart "movie-aac.mp4"
```

Chrome on macOS can't share system audio, so converting is the reliable fix there.

## Sharing a screen: echo protection

If you share a whole screen or window, your friends' voices coming out of your speakers would be
captured and sent straight back to them (an echo). So movie sound is only shared when it's safe:
sharing a **browser tab** (pick the "Chrome Tab" pane and tick "Share tab audio") always includes
sound; screen/window sound is included only when the browser confirms it filtered DDfans' own audio
out (recent Chrome/Brave). Otherwise the sound is dropped and the host sees how to fix it. Wearing
headphones as host removes the echo entirely. Streams are capped at 1080p / 30 fps so huge 4K files
can't crash the tab.

## Tips for phones

- iPhone: you can't use the microphone while a phone call is active, and Safari needs one tap before
  it plays sound ("Tap to enable sound").
- Hosting a movie file or sharing a screen needs a desktop browser (phones can watch and chat).

## How it connects

| Mode | When | Signaling | Notes |
| --- | --- | --- | --- |
| **MQTT** (static) | Hosted as static files | Public MQTT-over-WebSocket brokers | Presence has a heartbeat, so crashed tabs are dropped and the host role moves on |
| **Socket.IO** | `npm start` / any Node host | Your own server | Rooms live in memory on the server |

## Privacy note (static / MQTT mode)

Signaling uses **public** brokers and the room code is part of the topic name. Treat a room code like
a casual password: anyone who knows or guesses it can join and see the chat. Generated codes are
random (about 8.5×10¹¹ combinations) so they can't be guessed in practice; don't post them publicly.
For private screenings you can also run Socket.IO mode on your own server.

## Known limitations

- Chat history for late joiners uses retained MQTT messages (best effort): public brokers don't
  guarantee retention, and two people sending at the same instant can briefly share a history slot.
- Opus DTX/FEC voice tuning applies only if the remote browser honors the SDP line (Chrome, Edge,
  Firefox and Safari do).
