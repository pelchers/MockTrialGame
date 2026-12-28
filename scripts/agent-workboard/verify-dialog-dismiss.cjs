// Close each board dialog by clicking outside it or pressing Escape, on a private board.
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs/promises');
const { createRequire } = require('node:module');
const os = require('node:os');
const path = require('node:path');

// Use whichever install of Playwright the repository has.
function playwright() {
  const repo = path.resolve(__dirname, '../..');
  for (const dir of ['e2e', 'web', '.']) {
    try {
      return createRequire(path.join(repo, dir, 'package.json'))('@playwright/test');
    } catch {}
  }
  throw new Error('Install @playwright/test in e2e/, web/ or the repository root.');
}

async function main() {
  const { chromium, expect } = playwright();
  const work = await fs.mkdtemp(path.join(os.tmpdir(), 'workboard-dismiss-'));
  const root = path.join(work, 'repo');
  await fs.mkdir(root);
  execFileSync('git', ['init', '-q', '--template=', root], { windowsHide: true });
  const env = { ...process.env, AGENT_WORKBOARD_HOME: path.join(work, 'state') };
  const board = (action, input) =>
    execFileSync('python', ['-B', path.join(__dirname, 'board.py'), '--root', root, action], {
      cwd: root,
      env,
      input,
      encoding: 'utf8',
      windowsHide: true,
    }).trim();
  const url = board('start');
  let browser;
  try {
    const id = JSON.parse(
      board('create', JSON.stringify({ title: 'Close views from outside', create_adr: false })),
    ).id;
    browser = await chromium.launch();
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    page.on('dialog', () => assert.fail('The board opened a browser dialog.'));
    await page.goto(url);
    // Every dialog is centred and narrower than the page, so this point is on its backdrop.
    const outside = { x: 8, y: 400 };
    const isOpen = (dialog) => dialog.evaluate((node) => node.open);
    const opener = page.locator('[data-card="' + id + '"] .card-button');
    const details = page.locator('#detail-dialog');
    const openDetails = async () => {
      await opener.click();
      await expect(page.locator('#detail-title')).toHaveText('Close views from outside');
      await expect(page.locator('#detail-actions button').first()).toBeVisible();
      assert.equal(await isOpen(details), true, 'the opening click closed the card view');
    };

    // Card view: clicks inside keep it, a drag out of it keeps it, a click outside closes it.
    await openDetails();
    await page.locator('#detail-title').click();
    await page.locator('#detail-dialog .dialog-bar span').click();
    assert.equal(await isOpen(details), true, 'a click inside closed the card view');
    const title = await page.locator('#detail-title').boundingBox();
    await page.mouse.move(title.x + 4, title.y + title.height / 2);
    await page.mouse.down();
    await page.mouse.move(outside.x, outside.y, { steps: 8 });
    await page.mouse.up();
    assert.equal(await isOpen(details), true, 'a selection dragged outside closed the card view');
    await page.mouse.click(outside.x, outside.y);
    assert.equal(await isOpen(details), false, 'a click outside left the card view open');
    // The dialog's close event, which clears the link and restores focus, runs as a later task.
    await expect.poll(() => page.evaluate(() => location.search)).not.toContain('card=');
    await expect(opener).toBeFocused();
    await openDetails();
    await page.keyboard.press('Escape');
    assert.equal(await isOpen(details), false, 'Escape left the card view open');

    // A dialog over the card view: an outside click closes the top one only.
    const actionDialog = page.locator('#action-dialog');
    await openDetails();
    const attribution = page.getByRole('button', { name: 'Edit attribution' });
    await attribution.click();
    assert.equal(await isOpen(actionDialog), true);
    await page.locator('#action-title').click();
    assert.equal(await isOpen(actionDialog), true, 'a click inside closed the action');
    await page.mouse.click(outside.x, outside.y);
    assert.equal(await isOpen(actionDialog), false, 'a click outside left the action open');
    assert.equal(await isOpen(details), true, 'one click outside closed both layers');
    await expect(attribution).toBeFocused();
    await page.mouse.click(outside.x, outside.y);
    assert.equal(await isOpen(details), false);

    // Typed text keeps the form open on an outside click; × still discards it.
    const newCard = page.locator('#new-card');
    await newCard.click();
    await page.locator('#action-fields input[name="title"]').pressSequentially('Draft title');
    await page.mouse.click(outside.x, outside.y);
    assert.equal(await isOpen(actionDialog), true, 'an outside click discarded typed text');
    await expect(page.locator('#action-error')).toHaveText(/not saved/);
    await page.getByRole('button', { name: 'Close action' }).click();
    assert.equal(await isOpen(actionDialog), false);
    await newCard.click();
    await expect(page.locator('#action-fields input[name="title"]')).toHaveValue('');
    await page.mouse.click(outside.x, outside.y);
    assert.equal(await isOpen(actionDialog), false, 'an untouched form stayed open');
    await newCard.click();
    await page.keyboard.press('Escape');
    assert.equal(await isOpen(actionDialog), false, 'Escape left the form open');

    // Connection settings.
    const connection = page.locator('#connection-dialog');
    await page.locator('#connection-button').click();
    await page.locator('#connection-title').click();
    assert.equal(await isOpen(connection), true, 'a click inside closed connection settings');
    await page.mouse.click(outside.x, outside.y);
    assert.equal(await isOpen(connection), false, 'a click outside left connection settings open');
    await page.locator('#connection-button').click();
    await page.keyboard.press('Escape');
    assert.equal(await isOpen(connection), false, 'Escape left connection settings open');

    const cards = JSON.parse(board('status')).cards;
    assert.equal(cards, 1, 'closing views changed the board');
    console.log(
      JSON.stringify({
        chromium: browser.version(),
        cardView: 'outside click and Escape close; inside click and drag keep',
        stacked: 'outside click closes the top dialog only',
        typedText: 'outside click keeps the form; × discards',
        connection: 'outside click and Escape close',
      }),
    );
  } finally {
    try {
      await browser?.close();
    } finally {
      board('stop');
      await fs
        .rm(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
        .catch(() => {});
    }
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
