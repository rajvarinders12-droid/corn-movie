import test from 'node:test';
import assert from 'node:assert/strict';
import {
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
