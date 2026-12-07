import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assessStreamHealth,
  assessViewerStream,
  recoveryBackoffMs,
  preferStreamingCodecs,
  sortVideoCodecsForStreaming,
  buildFfmpegFixCommand,
  captureVideoSafely,
  chooseDegradationPreference,
  computeStreamDownscaleFactor,
  inspectMovieFileRisk,
} from '../public/stream-utils.js';

test('computeStreamDownscaleFactor uses track settings or video element dimensions', () => {
  assert.equal(
    computeStreamDownscaleFactor({ trackSettings: { width: 1920, height: 1080 } }),
    1
  );
  assert.equal(
    computeStreamDownscaleFactor({ trackSettings: { width: 3840, height: 2160 } }),
    2
  );
  // Fallback when captureStream track.getSettings() has no width/height yet
  assert.equal(
    computeStreamDownscaleFactor({ trackSettings: {}, videoWidth: 3840, videoHeight: 2160 }),
    2
  );
  assert.equal(
    computeStreamDownscaleFactor({ trackSettings: {}, videoWidth: 0, videoHeight: 0 }),
    1
  );
});

test('chooseDegradationPreference protects file mode from software encoder OOM', () => {
  assert.equal(
    chooseDegradationPreference({ sourceMode: 'file', maxBitrateBps: 8_000_000 }),
    'balanced'
  );
  assert.equal(
    chooseDegradationPreference({ sourceMode: 'file', maxBitrateBps: 14_000_000 }),
    'maintain-resolution'
  );
  assert.equal(
    chooseDegradationPreference({ sourceMode: 'tab', maxBitrateBps: 8_000_000 }),
    'maintain-resolution'
  );
});

test('inspectMovieFileRisk detects x265 + DDP mkv and picks appropriate ffmpeg command', () => {
  const shutter = inspectMovieFileRisk('Shutter.Island.2010.1080p.BluRay.DDP.5.1.x265-EDGE2020.mkv');
  assert.equal(shutter.isRiskyContainer, true);
  assert.equal(shutter.isHevc, true);
  assert.equal(shutter.hasSurroundAudio, true);
  assert.match(shutter.ffmpegCommand, /-c:v libx264/);
  assert.match(shutter.ffmpegCommand, /-c:a aac/);
  assert.match(shutter.warningText, /x265\/HEVC/i);

  const ac3Only = inspectMovieFileRisk('Movie.2024.1080p.DDP.5.1.x264.mkv');
  assert.equal(ac3Only.isHevc, false);
  assert.equal(ac3Only.hasSurroundAudio, true);
  assert.match(ac3Only.ffmpegCommand, /-c:v copy/);

  const safeMp4 = inspectMovieFileRisk('Movie.2024.1080p.mp4');
  assert.equal(safeMp4.isRiskyContainer, false);
  assert.equal(safeMp4.warningText, '');
  assert.match(buildFfmpegFixCommand('a"b.mkv'), /ab\.mkv/);
});

test('sortVideoCodecsForStreaming puts H.264 first, keeps every codec, helpers last', () => {
  const caps = [
    { mimeType: 'video/VP8' },
    { mimeType: 'video/rtx' },
    { mimeType: 'video/H264', sdpFmtpLine: 'packetization-mode=0;profile-level-id=42e01f' },
    { mimeType: 'video/AV1' },
    { mimeType: 'video/H264', sdpFmtpLine: 'packetization-mode=1;profile-level-id=42e01f' },
    { mimeType: 'video/VP9' },
    { mimeType: 'video/red' },
  ];
  const sorted = sortVideoCodecsForStreaming(caps);
  assert.equal(sorted.length, caps.length);
  assert.match(sorted[0].sdpFmtpLine, /packetization-mode=1/);
  assert.equal(sorted[1].mimeType, 'video/H264');
  assert.deepEqual(sorted.slice(2, 4).map((c) => c.mimeType), ['video/VP9', 'video/VP8']);
  assert.deepEqual(sorted.slice(-2).map((c) => c.mimeType).sort(), ['video/red', 'video/rtx']);
  assert.deepEqual(sortVideoCodecsForStreaming(undefined), []);
});

test('preferStreamingCodecs applies the order and is a safe no-op when unsupported', () => {
  let applied = null;
  const transceiver = { setCodecPreferences: (c) => { applied = c; } };
  const Receiver = { getCapabilities: () => ({ codecs: [{ mimeType: 'video/VP8' }, { mimeType: 'video/H264', sdpFmtpLine: 'packetization-mode=1' }] }) };
  assert.equal(preferStreamingCodecs(transceiver, Receiver), true);
  assert.equal(applied[0].mimeType, 'video/H264');
  assert.equal(preferStreamingCodecs({}, Receiver), false);
  assert.equal(preferStreamingCodecs(transceiver, undefined), false);
  assert.equal(preferStreamingCodecs(null, Receiver), false);
  const throwing = { setCodecPreferences: () => { throw new Error('nope'); } };
  assert.equal(preferStreamingCodecs(throwing, Receiver), false);
});

test('assessStreamHealth flags stalled and starved video, ignores paused playback', () => {
  const a = { framesEncoded: 100, bytesSent: 1_000_000, qualityLimitationReason: 'none' };
  assert.equal(assessStreamHealth(a, { ...a, framesEncoded: 220, bytesSent: 2_500_000 }, 5).status, 'ok');
  assert.equal(assessStreamHealth(a, { ...a, framesEncoded: 101, bytesSent: 1_000_500 }, 5).status, 'stalled');
  const starved = assessStreamHealth(a, { framesEncoded: 150, bytesSent: 1_100_000, qualityLimitationReason: 'bandwidth' }, 5);
  assert.equal(starved.status, 'starved');
  assert.ok(starved.kbps < 400);
  // A paused movie legitimately produces no frames
  assert.equal(assessStreamHealth(a, { ...a }, 5, { playing: false }).status, 'ok');
  assert.equal(assessStreamHealth(null, a, 5).status, 'ok');
  assert.equal(assessStreamHealth(a, a, 0).status, 'ok');
});

test('assessViewerStream detects frozen video but never blames a paused movie', () => {
  const a = { framesDecoded: 100, bytesReceived: 1_000_000 };
  assert.equal(assessViewerStream(a, { framesDecoded: 250, bytesReceived: 1_500_000 }, 5).status, 'ok');

  const noData = assessViewerStream(a, { ...a }, 5);
  assert.deepEqual([noData.status, noData.reason], ['frozen', 'no-data']);

  const stuckDecoder = assessViewerStream(a, { framesDecoded: 100, bytesReceived: 1_500_000 }, 5);
  assert.deepEqual([stuckDecoder.status, stuckDecoder.reason], ['frozen', 'no-frames']);

  // Paused movie / hidden tab / static share: silence is legitimate
  assert.equal(assessViewerStream(a, { ...a }, 5, { expectFrames: false }).status, 'ok');
  assert.equal(assessViewerStream(null, a, 5).status, 'ok');
  assert.equal(assessViewerStream(a, a, 0).status, 'ok');
});

test('recoveryBackoffMs doubles per attempt and is capped at one minute', () => {
  assert.equal(recoveryBackoffMs(0), 6000);
  assert.equal(recoveryBackoffMs(1), 12000);
  assert.equal(recoveryBackoffMs(2), 24000);
  assert.equal(recoveryBackoffMs(10), 60000);
  assert.equal(recoveryBackoffMs(-3), 6000);
  assert.equal(recoveryBackoffMs(undefined), 6000);
  assert.equal(recoveryBackoffMs('x'), 6000);
});

test('captureVideoSafely passes capped fps and falls back if fps arg throws', () => {
  let receivedFps = null;
  const fakeVideo = {
    captureStream(fps) {
      receivedFps = fps;
      return { id: 'stream-30' };
    },
  };
  assert.deepEqual(captureVideoSafely(fakeVideo, 30), { id: 'stream-30' });
  assert.equal(receivedFps, 30);

  let fallbackCalls = 0;
  const pickyVideo = {
    captureStream(fps) {
      if (fps !== undefined) throw new Error('arg unsupported');
      fallbackCalls += 1;
      return { id: 'stream-fallback' };
    },
  };
  assert.deepEqual(captureVideoSafely(pickyVideo, 30), { id: 'stream-fallback' });
  assert.equal(fallbackCalls, 1);
  assert.equal(captureVideoSafely(null), null);
});
