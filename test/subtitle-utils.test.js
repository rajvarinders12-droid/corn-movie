import test from 'node:test';
import assert from 'node:assert/strict';
import {
  activeSubtitleText,
  cleanCueText,
  decodeSubMessage,
  decodeSubtitleBuffer,
  encodeSubMessage,
  MAX_CUE_CHARS,
  parseSubtitles,
  parseTimestamp,
} from '../public/subtitle-utils.js';

test('parseTimestamp reads SRT commas, VTT dots and optional hours', () => {
  assert.equal(parseTimestamp('00:00:01,500'), 1.5);
  assert.equal(parseTimestamp('01:02:03.250'), 3723.25);
  assert.equal(parseTimestamp('02:03.500'), 123.5);
  assert.equal(parseTimestamp('00:00:01,5'), 1.5);
  assert.ok(Number.isNaN(parseTimestamp('nonsense')));
  assert.ok(Number.isNaN(parseTimestamp('')));
  assert.ok(Number.isNaN(parseTimestamp(undefined)));
});

test('cleanCueText strips tags and override codes, keeps entities readable, never emits markup', () => {
  assert.equal(cleanCueText('<i>Hello</i> <font color="red">there</font>'), 'Hello there');
  assert.equal(cleanCueText('{\\an8}Top line'), 'Top line');
  assert.equal(cleanCueText('Tom &amp; Jerry &lt;3'), 'Tom & Jerry <3');
  assert.equal(cleanCueText('  a  \n\n  b  '), 'a\nb');
  assert.equal(cleanCueText('x'.repeat(MAX_CUE_CHARS + 50)).length, MAX_CUE_CHARS);
});

test('parseSubtitles handles SRT with BOM, CRLF, numbering and multi-line cues', () => {
  const srt =
    '\uFEFF1\r\n00:00:01,000 --> 00:00:02,500\r\nHello <i>world</i>\r\nsecond line\r\n\r\n' +
    '2\r\n00:00:03,000 --> 00:00:04,000\r\nBye\r\n';
  const cues = parseSubtitles(srt);
  assert.deepEqual(cues, [
    { start: 1, end: 2.5, text: 'Hello world\nsecond line' },
    { start: 3, end: 4, text: 'Bye' },
  ]);
});

test('parseSubtitles handles WebVTT headers, notes, cue ids and settings', () => {
  const vtt =
    'WEBVTT\n\nNOTE this is a comment\n\nintro\n00:01.000 --> 00:02.000 align:start position:0%\nFirst\n\n' +
    '00:03.000 --> 00:04.000\n<c.yellow>Second</c>\n';
  assert.deepEqual(parseSubtitles(vtt), [
    { start: 1, end: 2, text: 'First' },
    { start: 3, end: 4, text: 'Second' },
  ]);
});

test('parseSubtitles skips broken blocks, sorts cues and tolerates junk input', () => {
  const srt =
    '2\n00:00:05,000 --> 00:00:06,000\nLater\n\n' +
    '1\n00:00:01,000 --> 00:00:00,500\nEnds before it starts\n\n' +
    '3\n00:00:07,000 --> 00:00:08,000\n\n\n' +
    '4\nbad --> worse\nNope\n\n' +
    '5\n00:00:01,000 --> 00:00:02,000\nEarlier\n';
  assert.deepEqual(
    parseSubtitles(srt).map((c) => c.text),
    ['Earlier', 'Later']
  );
  assert.deepEqual(parseSubtitles(''), []);
  assert.deepEqual(parseSubtitles(null), []);
  assert.deepEqual(parseSubtitles('just some text'), []);
});

test('activeSubtitleText finds the cue at a time, handles gaps, edges and overlaps', () => {
  const cues = parseSubtitles(
    '1\n00:00:01,000 --> 00:00:03,000\nA\n\n2\n00:00:02,000 --> 00:00:04,000\nB\n\n3\n00:00:10,000 --> 00:00:11,000\nC\n'
  );
  assert.equal(activeSubtitleText(cues, 0.5), '');
  assert.equal(activeSubtitleText(cues, 1), 'A');
  assert.equal(activeSubtitleText(cues, 2.5), 'A\nB'); // overlap stacks, oldest first
  assert.equal(activeSubtitleText(cues, 3), 'B'); // end is exclusive
  assert.equal(activeSubtitleText(cues, 4), '');
  assert.equal(activeSubtitleText(cues, 10.5), 'C');
  assert.equal(activeSubtitleText(cues, 99), '');
  assert.equal(activeSubtitleText([], 1), '');
  assert.equal(activeSubtitleText(cues, NaN), '');
});

test('activeSubtitleText stays fast and correct on a movie-sized track', () => {
  const cues = Array.from({ length: 20000 }, (_, i) => ({ start: i * 0.5, end: i * 0.5 + 0.4, text: `line ${i}` }));
  assert.equal(activeSubtitleText(cues, 5000.1), 'line 10000');
  assert.equal(activeSubtitleText(cues, 5000.45), '');
});

test('decodeSubtitleBuffer reads UTF-8 and falls back to Windows-1252', () => {
  assert.equal(decodeSubtitleBuffer(new TextEncoder().encode('café')), 'café');
  // "café" in Windows-1252 / Latin-1: 0xE9 is not valid UTF-8
  assert.equal(decodeSubtitleBuffer(new Uint8Array([0x63, 0x61, 0x66, 0xe9]).buffer), 'café');
});

test('subtitle messages round-trip and junk from the network is rejected', () => {
  assert.deepEqual(decodeSubMessage(encodeSubMessage({ t: 'cue', text: 'Hi' })), { t: 'cue', text: 'Hi' });
  assert.deepEqual(decodeSubMessage(encodeSubMessage({ t: 'cue', text: '' })), { t: 'cue', text: '' });
  assert.deepEqual(decodeSubMessage(encodeSubMessage({ t: 'subs', name: 'movie.srt' })), { t: 'subs', name: 'movie.srt' });
  assert.deepEqual(decodeSubMessage('{"t":"subs"}'), { t: 'subs', name: '' });
  assert.equal(decodeSubMessage('not json'), null);
  assert.equal(decodeSubMessage('null'), null);
  assert.equal(decodeSubMessage('{"t":"cue","text":5}'), null);
  assert.equal(decodeSubMessage('{"t":"evil"}'), null);
  assert.equal(decodeSubMessage(42), null);
  assert.ok(decodeSubMessage(encodeSubMessage({ t: 'cue', text: 'x'.repeat(100000) })).text.length <= MAX_CUE_CHARS * 3);
});
