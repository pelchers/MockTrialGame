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
};

const HOST = 'cdp-demo-caption';

/**
 * Shows "Step i of n" and the step text. On a desktop it sits small at the bottom left, clear of the
 * centered toasts and stacked above any fixed bar there. Under 640 px wide it sits at the top, because phone screens keep their tab bars
 * and sticky buttons (the things being tapped) at the bottom.
 */
export async function caption(page, text, index, total) {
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
    await caption(page, text, index, total);
    await page.waitForTimeout(PACE.before);
    await action();
    await caption(page, text, index, total);
    await page.waitForTimeout(PACE.after);
    steps.push(text);
  };
}

/** Types like a person, so the field fills on camera instead of appearing at once. */
export async function typeVisibly(locator, text) {
  await locator.click();
  await locator.pressSequentially(text, { delay: PACE.typeDelay });
}
