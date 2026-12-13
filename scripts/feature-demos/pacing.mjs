// Pacing for demo recordings a person can follow (record-feature-demo, 2026-12-12).
/* global document, window, getComputedStyle, setInterval, clearInterval -- the caption code runs in the page through page.evaluate. */
//
// The first library ran at a median of two seconds a step, too fast for a reviewer to read what
// happened. Each step now shows a caption naming it, holds on the screen before the action, runs the
// action at a human speed, and holds on the result. demos.py beside this file refuses a new
// recording under four seconds a step, so a recorder that skips this helper fails at publish.
//
// The caption lives in a closed shadow root on an aria-hidden host, so Playwright's text and role
// locators and axe never see it, and it ignores the pointer.
//
// A narrated recording (startTimeline, with narration.mjs) draws no caption on the page: it writes a
// timeline instead, and video/render.mjs cuts the published MP4 with the captions in a band at the
// bottom center and each step spoken by a local voice (narrate.py). Its lines are said out loud, so a
// narrated take refuses test-script words and sales talk (spoken.json) before it speaks or films them.
import { readFileSync } from 'node:fs';

/**
 * Milliseconds. `before` shows the starting state, `after` the result, `beat` a filled form before it
 * is sent; `slowMo` goes to launch().
 */
export const PACE = {
  before: 1600,
  after: 2600,
  final: 3500,
  beat: 1200,
  slowMo: 250,
  typeDelay: 45,
  // Narrated cut: the voice starts this long after its caption, and a step ends this long after the voice.
  lead: 250,
  tail: 700,
};

const HOST = 'cdp-demo-caption';

// One list for the recorder and the publisher (demos.py reads the same file).
const SPOKEN = JSON.parse(readFileSync(new URL('./spoken.json', import.meta.url), 'utf-8'));
const TELLS = SPOKEN.tells.map((tell) => ({ ...tell, re: new RegExp(tell.pattern, 'gi') }));

/**
 * The words in `text` a narrated demo must not say, each with what to say instead. Words inside
 * straight double quotes are skipped, so an on-screen label can still be named: Press "Verify".
 */
export function spokenTells(text) {
  const heard = String(text)
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/"[^"]*"/g, ' ');
  return TELLS.flatMap((tell) =>
    [...heard.matchAll(tell.re)].map((match) => ({ id: tell.id, word: match[0], say: tell.say })),
  );
}

/**
 * Throws before a narrated take speaks or shows a line that reads like a test script. Returns the line
 * with straight quotes, as the publisher stores it, so the band under the video matches the record.
 */
function sayable(text) {
  const [tell] = spokenTells(text);
  if (tell)
    throw new Error(
      `A narrated demo would say "${tell.word}" in "${text}". ${tell.say} (spoken.json: ${tell.id})`,
    );
  return String(text)
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"');
}

// A narrated recording keeps its captions out of the page: the cut (video/render.mjs) draws them in a
// band at the bottom center, under the screen, where they cannot cover the app's own bars and toasts.
const TIMELINES = new WeakMap();
const since = (timeline) => Date.now() - timeline.t0;

/**
 * Call right after page.screencast.start() for a narrated cut. Captions then go to the timeline, not
 * the page, and with a `narrator` (narration.mjs) every step holds until its spoken caption ends.
 * `title` and `role` name the clip for the opening line and the band; `key` (for example role-slug)
 * starts the names of its voice files.
 */
export function startTimeline(page, { narrator, title, role, size, key = 'take' } = {}) {
  const t0 = Date.now();
  // Every take names its own voice files, so a later take in the same run (one narrator, one folder)
  // never overwrites the lines an earlier take's timeline points at.
  const take = `${key}-${t0.toString(36)}`;
  const timeline = { t0, take, narrator, title, role, size, steps: [], notes: [] };
  TIMELINES.set(page, timeline);
  return timeline;
}

/** Call right after page.screencast.stop(). Returns the timeline for video/render.mjs (milliseconds from the start). */
export function stopTimeline(page) {
  const timeline = TIMELINES.get(page);
  if (!timeline) throw new Error('No timeline: call startTimeline() after screencast.start()');
  TIMELINES.delete(page);
  const { narrator, t0, take, ...rest } = timeline;
  return {
    version: 1,
    ...rest,
    startedAt: new Date(t0).toISOString(),
    stopMs: since(timeline),
    voice: narrator
      ? { engine: narrator.engine, model: narrator.model, voice: narrator.voice }
      : null,
  };
}

/** Holds until a spoken line that started at `start` (ms on the timeline) has ended, then the tail. */
async function holdFor(page, timeline, start, speech) {
  if (!speech) return null;
  const line = await speech;
  const left = start + PACE.lead + line.seconds * 1000 + PACE.tail - since(timeline);
  if (left > 0) await page.waitForTimeout(left);
  return { file: line.file, seconds: line.seconds, start: start + PACE.lead };
}

/**
 * The opening hold on the starting screen. In a narrated cut it speaks `text` (for example the clip's
 * title and role) and holds until the line ends.
 */
export async function opening(page, text) {
  const timeline = TIMELINES.get(page);
  if (!timeline) return page.waitForTimeout(PACE.before);
  const line = text ? sayable(text) : '';
  const start = since(timeline);
  const speech =
    timeline.narrator && line ? timeline.narrator.say(line, `${timeline.take}-intro`) : null;
  speech?.catch(() => {});
  await page.waitForTimeout(PACE.before);
  const voice = await holdFor(page, timeline, start, speech);
  timeline.intro = { text: line, start, end: since(timeline), voice };
}

/**
 * Shows "Step i of n" and the step text. On a desktop it sits small at the bottom left, clear of the
 * centered toasts and stacked above any fixed bar there. Under 640 px wide it sits at the top, because phone screens keep their tab bars
 * and sticky buttons (the things being tapped) at the bottom.
 */
export async function caption(page, text, index, total) {
  if (TIMELINES.has(page)) return; // The narrated cut draws it under the screen.
  await page
    .evaluate(
      ({ host, text, label }) => {
        const old = document.getElementById(host);
        if (old) clearInterval(old.timer);
        old?.remove();
        const narrow = window.innerWidth < 640;
        const el = document.createElement('div');
        el.id = host;
        el.setAttribute('aria-hidden', 'true');
        el.style.cssText =
          'position:fixed;z-index:2147483647;pointer-events:none;' +
          (narrow
            ? 'top:6px;left:6px;right:6px'
            : 'left:16px;bottom:16px;max-width:min(28vw,420px)');
        const root = el.attachShadow({ mode: 'closed' });
        root.innerHTML =
          '<div style="font:600 ' +
          (narrow ? '13px/1.3' : '14px/1.35') +
          ' system-ui,sans-serif;color:#fff;background:rgba(17,24,39,.9);' +
          'padding:8px 12px;border-radius:8px;box-shadow:0 4px 14px rgba(0,0,0,.25)">' +
          '<div style="font-size:11px;opacity:.75;letter-spacing:.04em;text-transform:uppercase"></div>' +
          '<div></div><div style="font-weight:500;color:#fde68a"></div></div>';
        const [small, body, note] = root.querySelectorAll('div > div');
        small.textContent = label;
        body.textContent = text;
        // The closed root hides these from tests and axe; waitingFor() reaches the note through the host.
        Object.defineProperty(el, 'note', { value: note });
        document.documentElement.appendChild(el);
        if (narrow) return;
        // Sit above any fixed bar the page keeps at the bottom left (an undo bar, a legend, a
        // toast), so the caption never hides the app's own messages. The caption ignores the
        // pointer, so hit testing sees what is underneath it.
        const barTop = () => {
          const r = el.getBoundingClientRect();
          let top = Infinity;
          for (const fx of [0.05, 0.5, 0.95])
            for (const fy of [0.1, 0.9])
              for (const hit of document.elementsFromPoint(
                r.left + r.width * fx,
                r.top + r.height * fy,
              ))
                for (let n = hit; n && n !== document.body; n = n.parentElement) {
                  const position = getComputedStyle(n).position;
                  if (position !== 'fixed' && position !== 'sticky') continue;
                  const b = n.getBoundingClientRect();
                  if (b.height < 200 && b.top > window.innerHeight - 260)
                    top = Math.min(top, b.top);
                  break;
                }
          return top;
        };
        for (let i = 0; i < 3; i++) {
          const top = barTop();
          if (top === Infinity) break;
          el.style.bottom = `${Math.ceil(window.innerHeight - top + 8)}px`;
        }
      },
      { host: HOST, text, label: total ? `Step ${index} of ${total}` : `Step ${index}` },
    )
    .catch(() => {}); // A page mid-navigation has no document yet; the next call puts it back.
}

async function setNote(page, text) {
  await page
    .evaluate(
      ({ host, text }) => {
        const el = document.getElementById(host);
        if (!el?.note) return;
        clearInterval(el.timer);
        el.note.textContent = text ? text + ' (0 s)' : '';
        if (!text) return;
        const start = Date.now();
        el.timer = setInterval(() => {
          el.note.textContent = `${text} (${Math.round((Date.now() - start) / 1000)} s)`;
        }, 1000);
      },
      { host: HOST, text },
    )
    .catch(() => {});
}

/**
 * For a step that waits on background work (a worker job, an email, a timer): shows what it waits for
 * and a running count of seconds under the caption, so a still screen reads as waiting, not frozen.
 */
export async function waitingFor(page, text, work) {
  const timeline = TIMELINES.get(page);
  if (timeline) {
    const note = { text: 'Waiting: ' + sayable(text), start: since(timeline), end: null };
    timeline.notes.push(note);
    try {
      return await work();
    } finally {
      note.end = since(timeline);
    }
  }
  await setNote(page, 'Waiting: ' + text);
  try {
    return await work();
  } finally {
    await setNote(page, '');
  }
}

/** A short hold inside a step, for example on a filled form before it is sent. */
export async function beat(page) {
  await page.waitForTimeout(PACE.beat);
}

/** Removes the caption, for a closing frame that shows only the product. */
export async function clearCaption(page) {
  const timeline = TIMELINES.get(page);
  if (timeline) {
    timeline.stepsEnd = since(timeline);
    return;
  }
  await page
    .evaluate((host) => {
      const el = document.getElementById(host);
      if (el) clearInterval(el.timer);
      el?.remove();
    }, HOST)
    .catch(() => {});
}

/**
 * Returns a `step(text, action)` for a journey: caption, hold on the before state, act, caption
 * again (a navigation drops it), hold on the result. `steps` collects the texts for publishing.
 */
export function pacedStep(page, steps, total) {
  return async (text, action) => {
    const index = steps.length + 1;
    const timeline = TIMELINES.get(page);
    const line = timeline ? sayable(text) : text;
    const start = timeline ? since(timeline) : 0;
    // The voice renders while the screen holds, so it is ready long before the step ends.
    const speech = timeline?.narrator?.say(
      line,
      `${timeline.take}-step-${String(index).padStart(2, '0')}`,
    );
    speech?.catch(() => {}); // A failed action must not leave the voice's rejection unhandled.
    await caption(page, text, index, total);
    await page.waitForTimeout(PACE.before);
    await action();
    await caption(page, text, index, total);
    await page.waitForTimeout(PACE.after);
    if (timeline) {
      const voice = await holdFor(page, timeline, start, speech);
      timeline.steps.push({ index, total, text: line, start, end: since(timeline), voice });
    }
    steps.push(line);
  };
}

/** Types like a person, so the field fills on camera instead of appearing at once. */
export async function typeVisibly(locator, text) {
  await locator.click();
  await locator.pressSequentially(text, { delay: PACE.typeDelay });
}
