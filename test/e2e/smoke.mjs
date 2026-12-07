/**
 * End-to-end smoke test: one host and one viewer in real Chrome.
 *
 *   npm run test:e2e
 *
 * Needs a Chrome/Chromium binary. It looks in the usual places; set CHROME_PATH to override.
 * The "movie" is recorded inside the browser from a canvas, so no media file is needed.
 */
import { existsSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { createWatchPartyServer } from '../../server.js';

const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
].filter(Boolean);

const chromePath = CHROME_CANDIDATES.find((p) => existsSync(p));
if (!chromePath) {
  console.error('No Chrome/Chromium found. Install one or set CHROME_PATH.');
  process.exit(2);
}

const steps = [];
function pass(name) {
  steps.push(name);
  console.log(`  ok  ${name}`);
}

async function main() {
  const { server } = createWatchPartyServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;

  const browser = await chromium.launch({
    executablePath: chromePath,
    headless: true,
    args: [
      '--autoplay-policy=no-user-gesture-required',
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream',
      '--no-first-run',
      '--disable-features=WebRtcHideLocalIpsWithMdns', // let two local pages find each other without mDNS
    ],
  });

  try {
    const hostPage = await (await browser.newContext()).newPage();
    const viewerPage = await (await browser.newContext()).newPage();
    // Lets the test fake a frozen picture: while __freezeStats is set, inbound video counters stop moving
    await viewerPage.addInitScript(() => {
      window.__freezeStats = false;
      let frozen = null;
      const orig = RTCPeerConnection.prototype.getStats;
      RTCPeerConnection.prototype.getStats = async function patched(...args) {
        const report = await orig.apply(this, args);
        if (!window.__freezeStats) {
          frozen = null;
          return report;
        }
        const out = new Map();
        report.forEach((r, id) => {
          if (r.type === 'inbound-rtp' && r.kind === 'video') {
            frozen = frozen || { framesDecoded: r.framesDecoded, bytesReceived: r.bytesReceived };
            out.set(id, { ...r, ...frozen });
          } else {
            out.set(id, r);
          }
        });
        return out;
      };
    });
    let recoveryLogged = false;
    viewerPage.on('console', (msg) => {
      if (msg.text().includes('[recovery]')) recoveryLogged = true;
    });
    for (const [label, page] of [['host', hostPage], ['viewer', viewerPage]]) {
      page.on('pageerror', (err) => {
        throw new Error(`${label} page error: ${err.message}`);
      });
    }

    // ---- host creates a party ----
    await hostPage.goto(base);
    await hostPage.fill('#nameInput', 'Hosty');
    await hostPage.uncheck('#joinMicCheckbox');
    await hostPage.click('#createPartyBtn');
    await hostPage.waitForFunction(() => {
      const t = document.getElementById('roomCodeLabel')?.textContent?.trim();
      return t && !/^-+$/.test(t);
    });
    const room = (await hostPage.textContent('#roomCodeLabel')).trim();
    pass(`host created room ${room}`);

    // ---- viewer joins ----
    await viewerPage.goto(`${base}/?room=${room}`);
    await viewerPage.fill('#nameInput', 'Viewy');
    await viewerPage.uncheck('#joinMicCheckbox');
    await viewerPage.click('#joinBtn');
    await viewerPage.waitForSelector('#partyView:not([hidden])');
    await hostPage.waitForFunction(() => document.querySelectorAll('.participant-chip').length >= 2);
    pass('viewer joined and host sees 2 participants');

    // ---- host streams a clip that was recorded in the browser ----
    const clipBase64 = await hostPage.evaluate(async () => {
      const canvas = document.createElement('canvas');
      canvas.width = 640;
      canvas.height = 360;
      const ctx = canvas.getContext('2d');
      const stream = canvas.captureStream(30);
      const recorder = new MediaRecorder(stream, { mimeType: 'video/webm;codecs=vp8' });
      const chunks = [];
      recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);
      const stopped = new Promise((r) => (recorder.onstop = r));
      recorder.start(100);
      const t0 = performance.now();
      await new Promise((resolve) => {
        const draw = () => {
          const t = (performance.now() - t0) / 1000;
          ctx.fillStyle = `hsl(${(t * 90) % 360} 70% 45%)`;
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.fillStyle = '#fff';
          ctx.font = '48px sans-serif';
          ctx.fillText(t.toFixed(2), 40 + (t * 80) % 400, 180);
          if (t < 3) requestAnimationFrame(draw);
          else resolve();
        };
        draw();
      });
      recorder.stop();
      await stopped;
      const buf = new Uint8Array(await new Blob(chunks, { type: 'video/webm' }).arrayBuffer());
      let bin = '';
      for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
      return btoa(bin);
    });
    await hostPage.setInputFiles('#movieFileInput', {
      name: 'smoke-clip.webm',
      mimeType: 'video/webm',
      buffer: Buffer.from(clipBase64, 'base64'),
    });
    await hostPage.waitForFunction(() => document.getElementById('nowPlayingLabel')?.textContent === 'smoke-clip.webm', null, {
      timeout: 15000,
    });
    await hostPage.evaluate(() => {
      const v = document.getElementById('movieVideo');
      v.loop = true; // the clip is only a few seconds long
      return v.play().catch(() => {});
    });
    pass('host is streaming the clip');

    // ---- viewer receives moving video frames ----
    await viewerPage.waitForFunction(
      () => {
        const v = document.getElementById('movieVideo');
        return v.videoWidth > 0 && !document.getElementById('waitingOverlay').offsetParent;
      },
      null,
      { timeout: 30000 }
    );
    const frames = () =>
      viewerPage.evaluate(() => document.getElementById('movieVideo').getVideoPlaybackQuality().totalVideoFrames);
    const f1 = await frames();
    await viewerPage.waitForTimeout(2000);
    const f2 = await frames();
    if (!(f2 - f1 >= 10)) throw new Error(`viewer frames are not flowing (${f1} -> ${f2})`);
    pass(`viewer video is playing (${f2 - f1} frames in 2 s)`);

    // ---- a frozen picture on the viewer is detected and a fresh video link is negotiated ----
    await viewerPage.evaluate(() => (window.__freezeStats = true));
    await viewerPage.waitForFunction(() => !document.getElementById('waitingOverlay').hidden, null, { timeout: 20000 });
    if (!recoveryLogged) throw new Error('overlay appeared but recovery was not logged');
    await viewerPage.evaluate(() => (window.__freezeStats = false));
    await viewerPage.waitForFunction(() => document.getElementById('waitingOverlay').hidden, null, { timeout: 30000 });
    const g1 = await frames();
    await viewerPage.waitForTimeout(2000);
    const g2 = await frames();
    if (!(g2 - g1 >= 10)) throw new Error(`video did not resume after recovery (${g1} -> ${g2})`);
    pass('frozen viewer picture was detected and the video link was rebuilt');

    // ---- subtitles reach the viewer as text ----
    await hostPage.setInputFiles('#subtitleFileInput', {
      name: 'smoke.srt',
      mimeType: 'application/x-subrip',
      buffer: Buffer.from('1\n00:00:00,000 --> 00:10:00,000\n<i>Hello from the host</i>\n'),
    });
    await viewerPage.waitForFunction(
      () => document.getElementById('subtitleLayer').textContent === 'Hello from the host',
      null,
      { timeout: 15000 }
    );
    pass('viewer shows the host subtitle line');
    await viewerPage.click('#ccBtn');
    await viewerPage.waitForFunction(() => document.getElementById('subtitleLayer').hidden);
    pass('CC button hides subtitles on the viewer');

    // ---- chat works both ways ----
    await hostPage.fill('#chatInput', 'ping from host');
    await hostPage.press('#chatInput', 'Enter');
    await viewerPage.waitForFunction(() => document.getElementById('chatMessages').textContent.includes('ping from host'));
    await viewerPage.fill('#chatInput', 'pong from viewer');
    await viewerPage.press('#chatInput', 'Enter');
    await hostPage.waitForFunction(() => document.getElementById('chatMessages').textContent.includes('pong from viewer'));
    pass('chat works in both directions');

    // ---- cinema mode toggles ----
    await viewerPage.click('#cinemaBtn');
    await viewerPage.waitForFunction(() => document.body.classList.contains('cinema'));
    await viewerPage.click('#cinemaBtn');
    await viewerPage.waitForFunction(() => !document.body.classList.contains('cinema'));
    pass('cinema mode toggles on and off');

    // ---- emoji panel: open from the smiley button, send, other side sees it ----
    await viewerPage.click('#emojiBtn');
    await viewerPage.waitForFunction(() => !document.getElementById('emojiPanel').hidden);
    await viewerPage.click('#emojiPanel button >> nth=0');
    await hostPage.waitForSelector('.floating-reaction', { timeout: 10000 });
    pass('emoji panel opens and a reaction reaches the host');
  } finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }
}

main()
  .then(() => {
    console.log(`\nE2E smoke test passed (${steps.length} checks).`);
    process.exit(0);
  })
  .catch((err) => {
    console.error(`\nE2E smoke test FAILED: ${err.stack || err.message}`);
    process.exit(1);
  });
