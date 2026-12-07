import test from 'node:test';
import assert from 'node:assert/strict';
import { addRecentRoom, averageRgb, MAX_RECENT_ROOMS, timeAgoLabel, toAmbientCss } from '../public/ui-utils.js';

test('averageRgb averages pixels, can look at a column range, and survives empty input', () => {
  // 2x1 image: one red pixel, one blue pixel
  const px = new Uint8ClampedArray([255, 0, 0, 255, 0, 0, 255, 255]);
  assert.deepEqual(averageRgb(px, 2), [128, 0, 128]);
  assert.deepEqual(averageRgb(px, 2, 0, 1), [255, 0, 0]);
  assert.deepEqual(averageRgb(px, 2, 1, 2), [0, 0, 255]);
  assert.deepEqual(averageRgb(new Uint8ClampedArray(0), 2), [0, 0, 0]);
  assert.deepEqual(averageRgb(null, 2), [0, 0, 0]);
  assert.deepEqual(averageRgb(px, 0), [0, 0, 0]);
});

test('toAmbientCss dims the colour and clamps bad input', () => {
  assert.equal(toAmbientCss([200, 100, 0], 0.5), 'rgb(100, 50, 0)');
  assert.equal(toAmbientCss([255, 255, 255], 2), 'rgb(255, 255, 255)');
  assert.equal(toAmbientCss([999, -5, NaN], 1), 'rgb(255, 0, 0)');
  assert.equal(toAmbientCss(undefined), 'rgb(0, 0, 0)');
});

test('addRecentRoom puts the newest first, dedupes, caps the list and ignores junk', () => {
  let list = [];
  list = addRecentRoom(list, 'abc-123', 1);
  list = addRecentRoom(list, 'XYZ9', 2);
  assert.deepEqual(list.map((r) => r.id), ['XYZ9', 'ABC-123']);

  list = addRecentRoom(list, 'ABC-123', 3);
  assert.deepEqual(list, [{ id: 'ABC-123', at: 3 }, { id: 'XYZ9', at: 2 }]);

  for (let i = 0; i < 10; i += 1) list = addRecentRoom(list, `ROOM${i}`, 10 + i);
  assert.equal(list.length, MAX_RECENT_ROOMS);
  assert.equal(list[0].id, 'ROOM9');

  assert.deepEqual(addRecentRoom(list, '<script>', 99), list);
  assert.deepEqual(addRecentRoom('garbage', 'OK123', 5), [{ id: 'OK123', at: 5 }]);
  assert.deepEqual(addRecentRoom([null, { id: 5 }, { id: 'GOOD1', at: 'x' }], 'FINE1', 1), [{ id: 'FINE1', at: 1 }]);
});

test('timeAgoLabel', () => {
  const now = 1_000_000_000;
  assert.equal(timeAgoLabel(now - 5_000, now), 'just now');
  assert.equal(timeAgoLabel(now - 5 * 60_000, now), '5 min ago');
  assert.equal(timeAgoLabel(now - 3 * 3_600_000, now), '3 h ago');
  assert.equal(timeAgoLabel(now - 2 * 86_400_000, now), '2 d ago');
  assert.equal(timeAgoLabel(now + 5_000, now), 'just now');
});
