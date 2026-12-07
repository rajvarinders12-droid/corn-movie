import test from 'node:test';
import assert from 'node:assert/strict';
import { avatarHue, linkify, shouldGroup, typingLabel, mentionsName, GROUP_WINDOW_MS } from '../public/chat-utils.js';

test('avatarHue is stable, case/space-insensitive, in range and varies between names', () => {
  assert.equal(avatarHue('Alex'), avatarHue('  alex '));
  const hues = ['Alex', 'Sam', 'Priya', 'Jordan', 'Mo'].map(avatarHue);
  for (const h of hues) assert.ok(Number.isInteger(h) && h >= 0 && h < 360);
  assert.ok(new Set(hues).size >= 4);
  assert.equal(avatarHue(undefined), avatarHue(''));
});

const links = (text) => linkify(text).filter((s) => s.type === 'link').map((s) => s.href);

test('linkify finds http(s) links and leaves everything else as text', () => {
  assert.deepEqual(linkify('hello world'), [{ type: 'text', text: 'hello world' }]);
  assert.deepEqual(links('watch https://example.com/a?b=1 now'), ['https://example.com/a?b=1']);
  assert.deepEqual(links('one https://a.com and two http://b.org/x'), ['https://a.com', 'http://b.org/x']);
});

test('linkify never links javascript:, data: or other schemes', () => {
  assert.deepEqual(links('javascript:alert(1)'), []);
  assert.deepEqual(links('click data:text/html,<script>alert(1)</script>'), []);
  assert.deepEqual(links('ftp://example.com/file'), []);
});

test('linkify strips trailing punctuation and unbalanced brackets', () => {
  assert.deepEqual(links('see https://x.com/a.'), ['https://x.com/a']);
  assert.deepEqual(links('(see https://x.com/a)'), ['https://x.com/a']);
  assert.deepEqual(links('is it https://x.com/a?'), ['https://x.com/a']);
  assert.deepEqual(links('a https://x.com/a, b'), ['https://x.com/a']);
});

test('linkify keeps balanced parentheses (Wikipedia-style URLs)', () => {
  assert.deepEqual(links('https://en.wikipedia.org/wiki/Foo_(bar)'), ['https://en.wikipedia.org/wiki/Foo_(bar)']);
  assert.deepEqual(links('(https://en.wikipedia.org/wiki/Foo_(bar))'), ['https://en.wikipedia.org/wiki/Foo_(bar)']);
});

test('linkify segments reassemble to the original text', () => {
  const text = 'a https://x.com/a. and (https://y.org/b) done';
  assert.equal(linkify(text).map((s) => s.text).join(''), text);
  assert.deepEqual(linkify(null), [{ type: 'text', text: '' }]);
});

test('shouldGroup: same sender within the window only, never system messages', () => {
  const m = (senderId, timestamp, system = false) => ({ senderId, timestamp, system });
  assert.equal(shouldGroup(m('a', 1000), m('a', 1000 + GROUP_WINDOW_MS)), true);
  assert.equal(shouldGroup(m('a', 1000), m('a', 1000 + GROUP_WINDOW_MS + 1)), false);
  assert.equal(shouldGroup(m('a', 1000), m('b', 1500)), false);
  assert.equal(shouldGroup(m('a', 1000, true), m('a', 1500)), false);
  assert.equal(shouldGroup(m('a', 1000), m('a', 1500, true)), false);
  assert.equal(shouldGroup(m('a', 2000), m('a', 1000)), false, 'out-of-order timestamps do not group');
  assert.equal(shouldGroup(null, m('a', 1)), false);
  assert.equal(shouldGroup(m('', 1), m('', 2)), false);
});

test('typingLabel for 0, 1, 2 and 3+ people', () => {
  assert.equal(typingLabel([]), '');
  assert.equal(typingLabel(['Alex']), 'Alex is typing...');
  assert.equal(typingLabel(['Alex', 'Sam']), 'Alex and Sam are typing...');
  assert.equal(typingLabel(['A', 'B', 'C']), '3 people are typing...');
  assert.equal(typingLabel(['', null, 'Zed']), 'Zed is typing...');
});

test('mentionsName is whole-word, case-insensitive and regex-safe', () => {
  assert.equal(mentionsName('hey @alex look', 'Alex'), true);
  assert.equal(mentionsName('@Alex', 'alex'), true);
  assert.equal(mentionsName('hey @alexander', 'Alex'), false);
  assert.equal(mentionsName('email a@alex.com', 'alex'), false);
  assert.equal(mentionsName('hi @Mary Jane!', 'Mary Jane'), true);
  assert.equal(mentionsName('hi @AxB', 'A.B'), false, 'regex metacharacters are escaped');
  assert.equal(mentionsName('hi @A.B', 'A.B'), true);
  assert.equal(mentionsName('hi @(x)', '(x'), true);
  assert.equal(mentionsName('hi', ''), false);
});
