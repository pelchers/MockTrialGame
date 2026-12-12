// Pacing for demo recordings a person can follow (record-feature-demo, 2026-12-12).
/* global document -- the caption code runs in the page through page.evaluate. */
//
// The first library ran at a median of two seconds a step, too fast for a reviewer to read what
// happened. Each step now shows a caption naming it, holds on the screen before the action, runs the
// action at a human speed, and holds on the result. demos.py beside this file refuses a new
// recording under four seconds a step, so a recorder that skips this helper fails at publish.
//
// The caption lives in a closed shadow root on an aria-hidden host, so Playwright's text and role
// locators and axe never see it, and it ignores the pointer.

/** Milliseconds. `before` shows the starting state, `after` the result; `slowMo` goes to launch(). */
export const PACE = { before: 1600, after: 2600, final: 3500, slowMo: 250, typeDelay: 45 };

const HOST = 'cdp-demo-caption';

/** Shows "Step i of n" and the step text at the bottom left of the page. */
export async function caption(page, text, index, total) {
  await page
    .evaluate(
      ({ host, text, label }) => {
        document.getElementById(host)?.remove();
        const el = document.createElement('div');
        el.id = host;
        el.setAttribute('aria-hidden', 'true');
        el.style.cssText =
          'position:fixed;left:16px;bottom:16px;z-index:2147483647;pointer-events:none;max-width:min(46vw,560px)';
        const root = el.attachShadow({ mode: 'closed' });
        root.innerHTML =
          '<div style="font:600 15px/1.35 system-ui,sans-serif;color:#fff;background:rgba(17,24,39,.88);' +
          'padding:10px 14px;border-radius:8px;box-shadow:0 4px 14px rgba(0,0,0,.25)">' +
          '<div style="font-size:12px;opacity:.75;letter-spacing:.04em;text-transform:uppercase"></div>' +
          '<div></div></div>';
        const [small, body] = root.querySelectorAll('div > div');
        small.textContent = label;
        body.textContent = text;
        document.documentElement.appendChild(el);
      },
      { host: HOST, text, label: total ? `Step ${index} of ${total}` : `Step ${index}` },
    )
    .catch(() => {}); // A page mid-navigation has no document yet; the next call puts it back.
}

/** Removes the caption, for a closing frame that shows only the product. */
export async function clearCaption(page) {
  await page.evaluate((host) => document.getElementById(host)?.remove(), HOST).catch(() => {});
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
