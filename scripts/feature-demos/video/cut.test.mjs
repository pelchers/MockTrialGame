// node --test scripts/feature-demos/video/cut.test.mjs (no install needed)
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkVoice, cutProps, wavSeconds } from './cut.mjs';

const voice = (file, start, seconds) => ({ file, start, seconds });
const timeline = {
  version: 1,
  title: 'Manage a storage location',
  role: 'buying-agent',
  stopMs: 12_500,
  intro: { text: 'x', start: 0, end: 3800, voice: voice('intro.wav', 250, 3.1) },
  steps: [
    {
      index: 1,
      total: 2,
      text: 'Open Settings.',
      start: 3800,
      end: 7500,
      voice: voice('a.wav', 4050, 2.5),
    },
    { index: 2, total: 2, text: 'Add it.', start: 7500, end: 10_500, voice: null },
  ],
  notes: [{ text: 'Waiting: the worker', start: 8000, end: null }],
  stepsEnd: 10_500,
};

test('builds the band on the recording clock', () => {
  // The recording ends half a second before the timeline does: stop() dropped the tail.
  const props = cutProps(timeline, { seconds: 12, width: 390, height: 844, video: 'screen.webm' });
  assert.equal(props.role, 'buying agent');
  assert.equal(props.total, 2);
  assert.deepEqual(
    props.cues.map((cue) => [cue.label, cue.step, cue.start, cue.end]),
    [
      ['', 0, 0, 3.8],
      ['Step 1 of 2', 1, 3.8, 7.5],
      ['Step 2 of 2', 2, 7.5, 10.5],
      ['Done', 0, 10.5, 13],
    ],
  );
  // Only spoken lines get a clip; each gets its own file name in the render's public folder.
  assert.deepEqual(
    props.voices.map((item) => [item.src, item.file, item.start]),
    [
      ['voice-1.wav', 'intro.wav', 0.25],
      ['voice-2.wav', 'a.wav', 4.05],
    ],
  );
  // An open wait ends with the steps.
  assert.deepEqual(props.notes, [{ text: 'Waiting: the worker', start: 8, end: 10.5 }]);
});

test('a longer or shorter recording keeps the start where it is', () => {
  for (const seconds of [11, 12.5, 16.4]) {
    const props = cutProps(timeline, { seconds, width: 1440, height: 900, video: 'screen.webm' });
    assert.equal(props.cues[1].start, 3.8);
    assert.equal(props.cues.at(-1).end, seconds + 1);
  }
});

test('refuses a timeline it cannot cut', () => {
  assert.throws(() => cutProps({ ...timeline, version: 2 }, { seconds: 1 }), /version 1/);
  assert.throws(() => cutProps({ ...timeline, steps: [] }, { seconds: 1 }), /no steps/);
});

function wav(seconds, rate = 24000) {
  const data = Math.round(seconds * rate) * 2;
  const b = Buffer.alloc(44 + data);
  b.write('RIFF', 0, 'ascii');
  b.writeUInt32LE(36 + data, 4);
  b.write('WAVEfmt ', 8, 'ascii');
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate * 2, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write('data', 36, 'ascii');
  b.writeUInt32LE(data, 40);
  return b;
}

test('refuses a voice file that is not the line the take recorded', () => {
  assert.equal(wavSeconds(wav(2.5)), 2.5);
  checkVoice({ file: 'a.wav', seconds: 2.5 }, wav(2.5));
  // A later take in the same folder wrote a different line under the same name.
  assert.throws(() => checkVoice({ file: 'a.wav', seconds: 4.5 }, wav(2.6)), /overwritten/);
  assert.throws(() => wavSeconds(Buffer.from('not a wav file at all, no header')), /Not a WAV/);
});
