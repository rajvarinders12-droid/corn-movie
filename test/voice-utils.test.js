import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildDisplayMediaOptions,
  buildMicConstraints,
  evaluateDisplayAudio,
  tuneVoiceSdp,
  computeRmsDb,
  levelToMeter,
  createSpeakingDetector,
  pickFallbackDevice,
  VOICE_MAX_BITRATE_BPS,
} from '../public/voice-utils.js';

const sdpWith = (fmtp) =>
  [
    'v=0',
    'm=audio 9 UDP/TLS/RTP/SAVPF 111 63',
    'a=rtpmap:111 opus/48000/2',
    ...(fmtp ? [`a=fmtp:111 ${fmtp}`] : []),
    'a=rtpmap:63 red/48000/2',
    '',
  ].join('\r\n');

test('buildMicConstraints asks for clean mono speech and honours an exact device', () => {
  const c = buildMicConstraints();
  assert.equal(c.video, false);
  assert.equal(c.audio.channelCount.ideal, 1);
  assert.equal(c.audio.echoCancellation.ideal, true);
  assert.equal(c.audio.noiseSuppression.ideal, true);
  assert.equal(c.audio.deviceId, undefined);
  assert.deepEqual(buildMicConstraints('abc').audio.deviceId, { exact: 'abc' });
});

test('tuneVoiceSdp rewrites an existing Opus fmtp line without duplicating keys', () => {
  const out = tuneVoiceSdp(sdpWith('minptime=10;useinbandfec=1'));
  const line = out.split('\r\n').find((l) => l.startsWith('a=fmtp:111'));
  assert.match(line, /usedtx=1/);
  assert.match(line, /stereo=0/);
  assert.match(line, new RegExp(`maxaveragebitrate=${VOICE_MAX_BITRATE_BPS}`));
  assert.equal(line.split('useinbandfec=').length - 1, 1);
  assert.equal(line.split('minptime=').length - 1, 1);
  assert.equal(out.split('\r\n').filter((l) => l.startsWith('a=fmtp:111')).length, 1);
});

test('tuneVoiceSdp adds an fmtp line when Opus has none, and honours a custom bitrate', () => {
  const out = tuneVoiceSdp(sdpWith(''), 24000);
  const lines = out.split('\r\n');
  const idx = lines.findIndex((l) => l.startsWith('a=rtpmap:111'));
  assert.match(lines[idx + 1], /^a=fmtp:111 .*maxaveragebitrate=24000/);
});

test('tuneVoiceSdp leaves SDP without Opus (and bad input) untouched', () => {
  const noOpus = 'v=0\r\nm=audio 9 RTP/AVP 0\r\na=rtpmap:0 PCMU/8000\r\n';
  assert.equal(tuneVoiceSdp(noOpus), noOpus);
  assert.equal(tuneVoiceSdp(''), '');
  assert.equal(tuneVoiceSdp(undefined), undefined);
});

test('computeRmsDb: silence is the floor, a full-scale square wave is ~0 dB', () => {
  assert.equal(computeRmsDb(new Uint8Array(512).fill(128)), -100);
  assert.equal(computeRmsDb(new Uint8Array(0)), -100);
  const square = new Uint8Array(512).map((_, i) => (i % 2 ? 255 : 0));
  assert.ok(computeRmsDb(square) > -1);
});

test('levelToMeter maps -60..-6 dB onto 0..1 and clamps', () => {
  assert.equal(levelToMeter(-100), 0);
  assert.equal(levelToMeter(-60), 0);
  assert.equal(levelToMeter(0), 1);
  assert.ok(Math.abs(levelToMeter(-33) - 0.5) < 1e-9);
  assert.equal(levelToMeter(NaN), 0);
});

test('speaking detector: ignores steady background hum, detects speech, does not flicker', () => {
  const d = createSpeakingDetector();
  let t = 0;
  // 3 s of steady fan noise at -58 dB never counts as speech
  for (; t < 3000; t += 60) assert.equal(d.update(-58, t), false);

  // Speech starts
  assert.equal(d.update(-28, t), true);
  t += 60;

  // A short dip (< 450 ms hold) between words must not drop the state
  for (let i = 0; i < 5; i += 1, t += 60) assert.equal(d.update(-70, t), true);

  // Speech again resets the hold timer
  assert.equal(d.update(-30, t), true);
  t += 60;

  // Sustained silence finally ends it
  let ended = false;
  for (let i = 0; i < 20; i += 1, t += 60) if (!d.update(-70, t)) { ended = true; break; }
  assert.ok(ended, 'detector should stop after the hold time');
});

test('speaking detector: a quiet microphone can still trigger', () => {
  const d = createSpeakingDetector();
  let t = 0;
  for (; t < 2000; t += 60) d.update(-80, t); // very quiet room
  assert.equal(d.update(-40, t), true);
});

test('buildDisplayMediaOptions asks the browser to drop this page\'s own audio and caps at 1080p', () => {
  const o = buildDisplayMediaOptions();
  assert.equal(o.audio.restrictOwnAudio, true);
  assert.equal(o.audio.echoCancellation, false);
  assert.equal(o.selfBrowserSurface, 'exclude');
  assert.equal(o.video.height.ideal, 1080);
});

test('evaluateDisplayAudio keeps tab audio and filtered audio, drops unfiltered system audio', () => {
  assert.deepEqual(evaluateDisplayAudio({ displaySurface: 'browser' }, {}), { keep: true, reason: 'tab' });
  for (const surface of ['monitor', 'window']) {
    assert.deepEqual(
      evaluateDisplayAudio({ displaySurface: surface }, { restrictOwnAudio: true }),
      { keep: true, reason: 'filtered' }
    );
    assert.deepEqual(
      evaluateDisplayAudio({ displaySurface: surface }, { restrictOwnAudio: false }),
      { keep: false, reason: 'unfiltered' }
    );
    assert.deepEqual(evaluateDisplayAudio({ displaySurface: surface }, {}), { keep: false, reason: 'unfiltered' });
  }
  assert.deepEqual(evaluateDisplayAudio({ displaySurface: 'browser' }, undefined), { keep: false, reason: 'none' });
  assert.deepEqual(evaluateDisplayAudio(undefined, undefined), { keep: false, reason: 'none' });
  // unknown surface + no filter confirmation is treated as unsafe
  assert.deepEqual(evaluateDisplayAudio(undefined, {}), { keep: false, reason: 'unfiltered' });
});

test('pickFallbackDevice prefers the saved device, then "default", then the first input', () => {
  const devices = [
    { kind: 'videoinput', deviceId: 'cam' },
    { kind: 'audioinput', deviceId: 'usb' },
    { kind: 'audioinput', deviceId: 'default' },
  ];
  assert.equal(pickFallbackDevice(devices, 'usb'), 'usb');
  assert.equal(pickFallbackDevice(devices, 'gone'), 'default');
  assert.equal(pickFallbackDevice(devices.slice(0, 2), 'gone'), 'usb');
  assert.equal(pickFallbackDevice([{ kind: 'videoinput', deviceId: 'cam' }], 'x'), '');
  assert.equal(pickFallbackDevice(undefined, 'x'), '');
});
