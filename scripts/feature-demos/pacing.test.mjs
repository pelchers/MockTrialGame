// node --test scripts/feature-demos/pacing.test.mjs
// The narrated take's word check (spoken.json). test_demos.py runs the same examples through demos.py,
// so the recorder and the publisher read the list the same way.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { opening, pacedStep, spokenTells, startTimeline, waitingFor } from './pacing.mjs';

const SPOKEN = JSON.parse(readFileSync(new URL('./spoken.json', import.meta.url), 'utf-8'));

test('every example is caught and every clean line passes', () => {
  for (const tell of SPOKEN.tells)
    assert.ok(
      spokenTells(tell.example).some((hit) => hit.id === tell.id),
      `${tell.id}: ${tell.example}`,
    );
  for (const line of SPOKEN.clean) assert.deepEqual(spokenTells(line), [], line);
  assert.equal(spokenTells('Open the list at 1440 by 900 and verify it.')[0].word, 'verify');
  // A curly-quoted label is skipped like a straight-quoted one.
  assert.deepEqual(spokenTells('Press \u201cVerify\u201d to finish.'), []);
});

/** Just enough of a Playwright page for the timeline path, which never touches the document. */
function fakePage() {
  return { waitForTimeout: async () => {}, evaluate: async () => {} };
}

test('a narrated take refuses a test-script line before it speaks or acts', async () => {
  const page = fakePage();
  const said = [];
  const narrator = {
    engine: 'test',
    model: 'test',
    voice: 'test',
    say: async (text) => {
      said.push(text);
      return { file: 'x.wav', seconds: 0.1 };
    },
  };
  startTimeline(page, { narrator, title: 'Trip', role: 'office' });
  await assert.rejects(opening(page, 'Navigate to the trip.'), /would say "Navigate"/);
  await opening(page, 'Signed in as office staff, we will open the trip.');
  let acted = false;
  const step = pacedStep(page, [], 2);
  await assert.rejects(
    step('Verify the total.', async () => {
      acted = true;
    }),
    /would say "Verify" in "Verify the total\."\. That is test-script language/,
  );
  assert.equal(acted, false);
  await step('Open the trip. The total shows.', async () => {
    acted = true;
  });
  assert.equal(acted, true);
  await assert.rejects(
    waitingFor(page, 'the worker sends the email', async () => {}),
    /the worker/,
  );
  assert.deepEqual(said, [
    'Signed in as office staff, we will open the trip.',
    'Open the trip. The total shows.',
  ]);
});

test('a silent take keeps its captions as they are', async () => {
  const page = fakePage();
  const steps = [];
  await pacedStep(page, steps, 1)('Verify the total.', async () => {});
  assert.deepEqual(steps, ['Verify the total.']);
});

test('the voice is sent ASCII JSON that decodes to the same line', async () => {
  const { asciiJson } = await import('./narration.mjs');
  const line = { text: 'The salesperson\u2019s menu \u2014 caf\u00e9, \u{1F697}' };
  const sent = asciiJson(line);
  assert.match(sent, /^[\x20-\x7e]*$/);
  assert.deepEqual(JSON.parse(sent), line);
});

test('a narrated take speaks and shows straight quotes, as the record stores them', async () => {
  const page = fakePage();
  const said = [];
  const narrator = {
    say: async (text) => {
      said.push(text);
      return { file: 'x.wav', seconds: 0.1 };
    },
  };
  startTimeline(page, { narrator });
  await opening(page, 'Signed in as the owner, we will open the salesperson\u2019s menu.');
  const steps = [];
  await pacedStep(page, steps, 1)('Open the rule\u2019s history.', async () => {});
  assert.deepEqual(said, [
    "Signed in as the owner, we will open the salesperson's menu.",
    "Open the rule's history.",
  ]);
  assert.deepEqual(steps, ["Open the rule's history."]);
});
