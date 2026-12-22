import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';

async function add(page: Page, title: string, deadline = "2030-11-12") {
  await page.getByRole('button', { name: 'Add task' }).click();
  await page.getByLabel('Task title').fill(title);
  await page.getByLabel('Deadline').fill(deadline);
  await page.getByRole('button', { name: 'Save task' }).click();
  await expect(page.getByText(title, { exact: true })).toBeVisible();
}

async function signIn(page: Page) {
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: 'Account & Security' }).click();
  await page.getByLabel('Username').fill('browser-test-owner');
  await page.getByLabel('Password').fill('disposable browser test password');
  const response = page.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname === '/v1/session');
  await page.getByRole('button', { name: 'Sign in' }).click();
  const result = await response;
  if (result.status() === 429) {
    const wait = Number(result.headers()['retry-after'] ?? 60) * 1000;
    test.setTimeout(test.info().timeout + wait + 10_000);
    await delay(wait + 1000);
    await page.getByLabel('Password').fill('disposable browser test password');
    await page.getByRole('button', { name: 'Sign in' }).click();
  }
  await expect(page.getByText('Signed in to this server.')).toBeVisible();
  await expect(page.getByText('Recovery epoch', { exact: true })).toHaveCount(0);
}

async function bind(page: Page) {
  await page.getByRole('button', { name: 'Back to Settings' }).click();
  await page.getByRole('button', { name: 'Synchronization' }).click();
  page.once('dialog', dialog => void dialog.accept());
  await page.getByRole('button', { name: 'Connect synchronization' }).click();
  await expect(page.getByRole('button', { name: 'Connect synchronization' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Sync now' })).toBeEnabled({ timeout: 15_000 });
}

async function sync(page: Page) {
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: 'Synchronization' }).click();
  await page.getByRole('button', { name: 'Sync now' }).click();
  await expect(page.getByRole('button', { name: 'Sync now' })).toBeEnabled({ timeout: 15_000 });
  await page.getByRole('button', { name: 'To-do' }).click();
}

test('Settings separates account controls and advanced diagnostics', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Backup & Recovery' })).toBeVisible();
  await expect(page.getByLabel('Username')).toHaveCount(0);
  await page.getByRole('button', { name: 'Account & Security' }).click();
  await expect(page.getByLabel('Username')).toBeVisible();
  await page.getByRole('button', { name: 'Back to Settings' }).click();
  await page.getByRole('button', { name: 'About LifeApp' }).click();
  await expect(page.getByText('Recovery epoch', { exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Advanced diagnostics' }).click();
  await expect(page.getByText('Server origin', { exact: true })).toBeVisible();
});

test('LifeApp branding and navigation adapt to phone and desktop layouts', async ({ page }, testInfo) => {
  await page.goto('/');
  await expect(page).toHaveTitle('LifeApp');
  const brand = page.locator('.brand');
  await expect(brand.locator('span')).toHaveText('LifeApp');
  expect(await brand.locator('img').evaluate((image: HTMLImageElement) => image.decode().then(() => image.naturalWidth))).toBe(192);
  const nav = page.getByRole('navigation', { name: 'Main navigation' });
  await expect(nav.getByRole('button', { name: 'To-do' })).toHaveAttribute('aria-current', 'page');
  await add(page, 'Review weekly budget');
  const dueToday = await page.evaluate(() => {
    const date = new Date();
    return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');
  });
  await add(page, 'Prepare training plan', dueToday);
  await expect(page.getByRole('heading', { name: 'Due today' })).toBeVisible();
  await page.getByRole('button', { name: 'Hide navigation' }).click();
  await expect(nav).toBeHidden();
  await page.getByRole('button', { name: 'Show navigation' }).click();
  await expect(nav).toBeVisible();
  for (const [name, width, height] of [['phone', 320, 700], ['desktop', 1366, 900]] as const) {
    await page.setViewportSize({ width, height });
    await expect(page.getByRole('button', { name: 'Add task' })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    const bounds = await nav.boundingBox();
    expect(bounds).toBeTruthy();
    if (name === 'phone') expect(bounds!.y + bounds!.height).toBeCloseTo(height, 0);
    else expect(bounds!.width).toBeLessThan(240);
    await page.screenshot({ path: testInfo.outputPath('lifeapp-' + name + '.png') });
  }
  await nav.getByRole('button', { name: 'Expenses' }).click();
  await expect(nav.getByRole('button', { name: 'Expenses' })).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('button', { name: 'Add Expense' })).toBeVisible();
});

test('offline Download My Data verifies hashes and describes local coverage', async ({ page, context }) => {
  await page.goto('/');
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  await context.setOffline(true);
  await add(page, 'Exported offline task');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: 'Backup & Recovery' }).click();
  const downloading = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download My Data' }).click();
  const download = await downloading;
  const path = await download.path();
  expect(path).toBeTruthy();
  expect(download.suggestedFilename()).toBe('LifeApp-MyData.zip');
  const unpack = (entry: string) => execFileSync('unzip', ['-p', path!, entry]);
  const manifest = JSON.parse(unpack('manifest.json').toString());
  expect(manifest.completeAcrossDevices).toBe(false);
  expect(manifest.knownQueuedChanges).toBe(1);
  expect(manifest.recordCounts.todos).toBe(1);
  for (const file of manifest.files) {
    const bytes = unpack(file.path);
    expect(bytes.length).toBe(file.bytes);
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(file.sha256);
  }
  expect(unpack('data/todos.json').toString()).toContain('Exported offline task');
  expect(JSON.parse(unpack('expenses/expenses.json').toString())).toEqual([]);
  expect(unpack('expenses/expenses.csv').toString()).toMatch(/^id,date,name,amount,currency,/);
});

test('iPhone-sized offline shell reopens queued changes and survives worker update', async ({ context, page }) => {
  await page.goto('/');
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  const manifest = await (await context.request.get('/manifest.webmanifest')).json();
  expect(manifest.display).toBe('standalone');
  expect(manifest.id).toBe('/');
  await context.setOffline(true);
  await add(page, 'Offline browser task');
  await page.reload();
  await expect(page.getByText('Offline browser task')).toBeVisible();
  await page.getByRole('checkbox', { name: 'Complete Offline browser task' }).click();
  await expect(page.getByRole('heading', { name: 'Completed' })).toBeVisible();
  await page.getByRole('checkbox', { name: 'Reopen Offline browser task' }).click();
  await expect(page.getByRole('heading', { name: 'Upcoming' })).toBeVisible();
  await add(page, 'Delete locally');
  page.once('dialog', dialog => void dialog.accept());
  await page.getByRole('button', { name: 'Delete Delete locally' }).click();
  await expect(page.getByText('Delete locally', { exact: true })).toHaveCount(0);
  await expect(page.getByText('5 pending')).toBeVisible();
  await context.setOffline(false);
  const file = 'dist/sw.js';
  const original = await readFile(file, 'utf8');
  try {
    await writeFile(file, original.replace(/lifeapp-shell-[a-f0-9]{24}/, 'lifeapp-shell-browser-update-test'));
    await page.evaluate(async () => { await (await navigator.serviceWorker.getRegistration())!.update(); });
    await expect(page.getByRole('button', { name: 'Reload app' })).toBeVisible();
    await Promise.all([
      page.waitForEvent('framenavigated', { predicate: frame => frame === page.mainFrame(), timeout: 10_000 }),
      page.getByRole('button', { name: 'Reload app' }).click(),
    ]);
    await expect(page.getByText('Offline browser task')).toBeVisible();
    await expect(page.getByText('5 pending')).toBeVisible();
    const cached = await page.evaluate(async () => (await Promise.all((await caches.keys()).map(async name =>
      (await (await caches.open(name)).keys()).map(request => new URL(request.url).pathname)))).flat());
    expect(await page.evaluate(() => caches.keys())).toContain('lifeapp-shell-browser-update-test');
    expect(cached).toContain('/index.html');
    expect(cached.some(path => path.startsWith('/v1/'))).toBe(false);
  } finally {
    await writeFile(file, original);
  }
});

test('two browser stores exchange tasks and resolve offline conflicts against Ktor', async ({ browser, page, context }) => {
  const other = await browser.newContext({ ignoreHTTPSErrors: true });
  try {
    const second = await other.newPage();
    await page.clock.install();
    await page.goto('/');
    await signIn(page);
    await bind(page);
    await page.getByRole('button', { name: 'To-do' }).click();
    await add(page, 'Cross-device task');
    await expect(page.getByText('0 pending')).toBeVisible();

    await second.goto('/');
    await signIn(second);
    await bind(second);
    await second.getByRole('button', { name: 'To-do' }).click();
    await expect(second.getByText('Cross-device task', { exact: true })).toBeVisible();
    await add(second, 'Created on second browser');
    await expect(second.getByText('0 pending')).toBeVisible();
    await page.clock.fastForward(5 * 60 * 1000);
    await expect(page.getByText('Created on second browser', { exact: true })).toBeVisible();

    await context.setOffline(true);
    await other.setOffline(true);
    for (const [device, title] of [[page, 'First offline edit'], [second, 'Second offline edit']] as const) {
      await device.getByRole('button', { name: 'Edit Cross-device task' }).click();
      await device.getByLabel('Task title').fill(title);
      await device.getByRole('button', { name: 'Save task' }).click();
      await expect(device.getByText(title, { exact: true })).toBeVisible();
    }
    await context.setOffline(false);
    await expect(page.getByText('0 pending')).toBeVisible();
    await other.setOffline(false);
    await expect(second.getByRole('heading', { name: 'Conflicts to review' })).toBeVisible();
    await expect(second.getByText(/First offline edit ·/)).toBeVisible();
    await expect(second.getByText(/Second offline edit ·/)).toBeVisible();
    await second.locator('.variant').filter({ hasText: 'Second offline edit' }).getByRole('button', { name: 'Keep this version' }).click();
    await expect(second.getByText('Second offline edit', { exact: true })).toBeVisible();
    await expect(second.getByText('0 pending')).toBeVisible();
    await sync(page);
    await expect(page.getByText('Second offline edit', { exact: true })).toBeVisible();

    async function syncExpenses(device: Page) {
      await device.getByRole('button', { name: 'Settings', exact: true }).click();
      if (!await device.getByRole('heading', { name: 'Synchronization' }).isVisible()) {
        await device.getByRole('button', { name: 'Synchronization' }).click();
      }
      await device.getByRole('button', { name: 'Sync now', exact: true }).click();
      await expect(device.getByRole('button', { name: 'Sync now', exact: true })).toBeEnabled();
      await device.getByRole('button', { name: 'Expenses', exact: true }).click();
    }

    for (const device of [page, second]) {
      await device.getByRole('button', { name: 'Expenses', exact: true }).click();
      await expect(device.locator('.sync-status strong')).toHaveText('Up to date');
    }
    await context.setOffline(true);
    await page.getByRole('button', { name: 'Add Expense' }).click();
    await page.getByLabel('Amount (₹)').fill('1.03');
    await page.getByLabel('Expense name').fill('Cross-device expense');
    await page.getByRole('button', { name: 'Category · Choose' }).click();
    await page.getByRole('button', { name: 'Groceries', exact: true }).click();
    await page.getByRole('button', { name: 'Paid From · Choose' }).click();
    await page.getByRole('button', { name: 'Cash', exact: true }).click();
    await page.getByRole('button', { name: 'Save Expense' }).click();
    await expect(page.getByText('1 expense changes waiting.')).toBeVisible();
    await context.setOffline(false);
    await expect(page.getByText('1 expense changes waiting.')).toHaveCount(0);
    await syncExpenses(second);
    await expect(second.getByRole('heading', { name: 'Cross-device expense' })).toBeVisible();
    await page.getByRole('button', { name: 'Delete', exact: true }).click();
    await page.getByRole('button', { name: 'Confirm Delete' }).click();
    await expect.poll(async () => {
      await syncExpenses(second);
      return second.getByRole('heading', { name: 'Cross-device expense' }).count();
    }).toBe(0);
    await second.getByRole('button', { name: 'Recently Deleted' }).click();
    await expect(second.getByRole('heading', { name: 'Cross-device expense' })).toBeVisible();

    await context.setOffline(true);
    await page.getByRole('button', { name: 'Workouts', exact: true }).click();
    await page.getByRole('button', { name: 'Exercises', exact: true }).click();
    await page.getByRole('button', { name: 'New exercise' }).click();
    await page.getByLabel('Exercise name').fill('Cross-device press');
    await page.getByRole('button', { name: 'Save exercise' }).click();
    await expect(page.getByRole('heading', { name: 'Cross-device press' })).toBeVisible();
    await context.setOffline(false);
    await expect(page.locator('.sync-status strong')).toHaveText('Up to date');
    await syncExpenses(second);
    await second.getByRole('button', { name: 'Workouts', exact: true }).click();
    await second.getByRole('button', { name: 'Exercises', exact: true }).click();
    await expect(second.getByRole('heading', { name: 'Cross-device press' })).toBeVisible();
  } finally { await other.close(); }
});

test('lost acknowledgment and expired browser session retain the operation', async ({ context, page }) => {
  await page.goto('/');
  await signIn(page);
  await bind(page);
  await page.getByRole('button', { name: 'To-do' }).click();
  await page.route('**/v1/sync/push', async route => {
    const result = await route.fetch();
    expect(result.status()).toBe(200);
    await route.abort();
  });
  await add(page, 'Retry after lost receipt');
  await expect(page.locator('.sync-status strong')).toHaveText('Needs attention');
  await expect(page.getByText('1 pending')).toBeVisible();
  await page.unroute('**/v1/sync/push');
  await context.clearCookies();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: 'Synchronization' }).click();
  await page.getByRole('button', { name: 'Sync now' }).click();
  await expect(page.getByRole('button', { name: 'Sign in again' })).toBeVisible();
  await page.getByRole('button', { name: 'Back to Settings' }).click();
  await expect(page.getByText('1 pending')).toBeVisible();
  await signIn(page);
  await expect(page.getByText('0 pending')).toBeVisible();
  await page.getByRole('button', { name: 'To-do' }).click();
  await expect(page.getByText('Retry after lost receipt', { exact: true })).toHaveCount(1);
  const feed = await page.evaluate(async () => {
    const session = await (await fetch('/v1/session')).json();
    return await (await fetch('/v1/sync/pull?after=0&epoch=' + session.scope.epoch)).json();
  });
  expect(feed.entries.filter((entry: { operation: { record: { title: string } } }) =>
    entry.operation.record.title === 'Retry after lost receipt')).toHaveLength(1);
});

test('workout logbook drafts, deletion and PDF work offline', async ({ page, context }, testInfo) => {
  await page.goto('/');
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
  await page.reload();
  await context.setOffline(true);
  await page.getByRole('button', { name: 'Workouts', exact: true }).click();
  await page.getByRole('button', { name: 'Exercises', exact: true }).click();
  await page.getByRole('button', { name: 'New exercise' }).click();
  await page.getByLabel('Exercise name').fill('Bench Press');
  await page.getByLabel('Category', { exact: true }).fill('Chest');
  await page.getByRole('button', { name: 'Save exercise' }).click();
  await expect(page.getByRole('heading', { name: 'Bench Press' })).toBeVisible();
  await page.getByRole('button', { name: 'Routines', exact: true }).click();
  await page.getByRole('button', { name: 'New routine' }).click();
  await page.getByLabel('Routine name').fill('Push');
  await page.getByRole('button', { name: 'Add Bench Press' }).click();
  await page.getByLabel('Planned sets').fill('1');
  await page.getByRole('button', { name: 'Save routine' }).click();
  await expect(page.getByRole('heading', { name: 'Push', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Log', exact: true }).click();
  for (let day = 10; day <= 14; day++) {
    await page.getByRole('button', { name: 'Add workout' }).click();
    await page.getByLabel('Workout date').fill('2026-10-' + day);
    await page.getByRole('combobox', { name: 'Routine', exact: true }).selectOption({ label: 'Push' });
    await page.locator('summary').filter({ hasText: 'Bench Press' }).click();
    await page.getByLabel('Repetitions').fill(String(day));
    await page.getByRole('button', { name: 'Save workout' }).click();
  }
  await page.getByRole('button', { name: 'Add workout' }).click();
  await page.getByLabel('Workout date').fill('2026-11-12');
  await page.getByRole('combobox', { name: 'Routine', exact: true }).selectOption({ label: 'Push' });
  await page.locator('summary').filter({ hasText: 'Bench Press' }).click();
  await page.getByLabel('Weight', { exact: true }).fill('105.5');
  await page.getByRole('combobox', { name: 'Unit', exact: true }).selectOption('LB');
  await page.getByLabel('Repetitions').fill('8');
  await page.getByRole('button', { name: 'Copy previous set' }).click();
  await page.getByLabel('Repetitions').nth(1).fill('7');
  await page.getByLabel('Exercise remarks').fill('Try a slower descent');
  await page.getByLabel('Workout minutes').fill('72');
  await page.getByLabel('Average heart rate (BPM)').fill('136');
  await page.getByRole('button', { name: 'History', exact: true }).click();
  await page.getByRole('button', { name: 'Log', exact: true }).click();
  await expect(page.getByLabel('Workout minutes')).toHaveValue('72');
  await page.reload();
  await page.getByRole('button', { name: 'Workouts', exact: true }).click();
  await page.locator('summary').filter({ hasText: 'Bench Press' }).click();
  await expect(page.getByLabel('Exercise remarks')).toHaveValue('Try a slower descent');
  await page.screenshot({ path: testInfo.outputPath('workout-entry.png'), fullPage: true });
  await page.getByRole('button', { name: 'Save workout' }).click();
  await page.getByRole('button', { name: 'History', exact: true }).click();
  const card = page.getByRole('button', { name: /2026-11-12.*Push/ });
  await expect(card).toBeVisible();
  await expect(page.locator('.workout-history-link')).toHaveCount(5);
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(page.locator('.workout-history-link')).toHaveCount(1);
  await expect(page.locator('.workout-history-link')).toContainText('2026-10-10');
  await page.getByRole('button', { name: 'Previous', exact: true }).click();
  await page.getByRole('button', { name: 'Exercise Progress' }).click();
  await page.getByLabel('Search exercises').fill('bench');
  await page.getByRole('button', { name: 'Bench Press', exact: true }).click();
  await expect(page.getByText('105.5 LB × 8 reps', { exact: true })).toBeVisible();
  await expect(page.getByText('105.5 LB × 7 reps', { exact: true })).toBeVisible();
  await expect(page.getByText('Try a slower descent')).toBeVisible();
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Push · 2026-10-10' })).toBeVisible();
  await expect(page.getByText('10 reps', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'History', exact: true }).click();
  await expect(page.getByText('105.5 LB × 8 reps', { exact: true })).toHaveCount(0);
  await card.click();
  await page.getByRole('button', { name: 'Bench Press', exact: true }).click();
  await expect(page.getByText('105.5 LB × 8 reps', { exact: true })).toBeVisible();
  await expect(page.getByText('105.5 LB × 7 reps', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Back to exercises' }).click();
  await page.getByRole('button', { name: 'Edit workout' }).click();
  await page.locator('summary').filter({ hasText: 'Bench Press' }).click();
  await page.getByLabel('Exercise remarks').fill('Edited remarks');
  await page.getByRole('button', { name: 'Save workout' }).click();
  await page.getByRole('button', { name: 'History', exact: true }).click();
  await card.click();
  await page.screenshot({ path: testInfo.outputPath('workout-history.png'), fullPage: true });
  await page.getByRole('button', { name: 'Delete workout' }).click();
  await expect(page.getByRole('alertdialog')).toContainText('Push · 2026-11-12');
  await page.getByRole('button', { name: 'Confirm delete' }).click();
  await page.getByRole('button', { name: 'Export monthly PDF' }).click();
  await page.getByLabel('Month', { exact: true }).fill('2026-11');
  await expect(page.getByText('No recorded workouts this month.')).toBeVisible();
  await page.getByRole('button', { name: 'Back to workouts' }).click();
  await page.getByText('Recently deleted', { exact: true }).click();
  await page.getByRole('button', { name: 'Restore workout' }).click();
  await expect(card).toBeVisible();
  await page.getByRole('button', { name: 'Export monthly PDF' }).click();
  await page.getByLabel('Month', { exact: true }).fill('2026-11');
  await expect(page.getByText('136 BPM · 1 measured sessions')).toBeVisible();
  await expect(page.getByText('Edited remarks', { exact: true })).toBeVisible();
  await page.getByLabel('Compact landscape').check();
  await expect(page.getByRole('columnheader', { name: 'Recorded sets' })).toBeVisible();
  const pdf = await page.pdf({ preferCSSPageSize: true });
  expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
});

test('Habits shows structured months and hides handwriting modules', async ({ context, page }) => {
  await page.goto('/');
  await signIn(page);
  await bind(page);
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  await expect(page.getByRole('navigation').getByRole('button', { name: /Journal|Planner|Notebook/ })).toHaveCount(0);
  const session = await (await context.request.get('/v1/session')).json();
  const headers = { Origin: new URL(page.url()).origin, 'X-CSRF-Token': session.csrfToken,
    'X-LifeApp-Dataset': session.scope.dataset, 'X-LifeApp-Epoch': session.scope.epoch };
  async function commitArchive(kind: 'planner' | 'notebook' | 'habits', alternative = false) {
    const archive = execFileSync('python3', ['../../contracts/fixtures/editable-archive.py', kind, ...(alternative ? ['alternative'] : [])]);
    const version = randomUUID();
    const sha256 = createHash('sha256').update(archive).digest('hex');
    expect((await context.request.put('/v1/editable/staged/' + version, {
      headers: { ...headers, 'Content-Type': 'application/octet-stream', 'X-Content-SHA256': sha256 }, data: archive,
    })).status()).toBe(204);
    expect((await context.request.post('/v1/editable/versions/' + version + '/commit', {
      headers, data: { sha256, parents: [] },
    })).status()).toBe(204);
    return version;
  }
  await commitArchive('planner');
  await commitArchive('notebook');
  await commitArchive('habits');
  await page.getByRole('button', { name: 'Habits', exact: true }).click();
  await expect(page.getByRole('button', { name: /Planner ·|Notebook ·/ })).toHaveCount(0);
  await page.getByLabel('Month', { exact: true }).fill('2026-11');
  const reading = page.getByRole('checkbox', { name: 'Reading, 2026-11-02', exact: true });
  await expect(reading).toBeVisible();
  await context.setOffline(true);
  await reading.click();
  await expect(page.getByText('1 habit changes waiting to sync.')).toBeVisible();
  await page.reload();
  await page.getByRole('button', { name: 'Habits', exact: true }).click();
  await page.getByLabel('Month', { exact: true }).fill('2026-11');
  await expect(reading).toBeChecked();
  await page.clock.install();
  const initialAttempt = page.waitForResponse(response =>
    response.request().method() === 'POST' && response.url().endsWith('/habit-check'));
  await context.setOffline(false);
  let attempt = await initialAttempt;
  for (let retry = 0; retry < 3 && attempt.status() === 429; retry++) {
    await expect(page.locator('.sync-status strong')).toHaveText('Needs attention');
    await expect(page.locator('.sync-status strong')).not.toHaveText('Syncing');
    const waitSeconds = Number(attempt.headers()['retry-after'] ?? 2);
    [attempt] = await Promise.all([
      page.waitForResponse(response => response.request().method() === 'POST' && response.url().endsWith('/habit-check')),
      page.clock.fastForward((waitSeconds + 1) * 1000),
    ]);
  }
  expect(attempt.ok()).toBe(true);
  await expect(page.getByText('1 habit changes waiting to sync.')).toHaveCount(0, { timeout: 15_000 });
  const updated = await (await context.request.get('/v1/editable/versions?kind=habits', { headers })).json();
  const latest = updated.items.find((row: { current: boolean }) => row.current);
  await expect.poll(async () => {
    const response = await context.request.get('/v1/editable/versions/' + latest.id + '/preview', { headers });
    if (response.status() === 429) return [];
    expect(response.ok()).toBe(true);
    const preview = await response.json();
    return preview.habits.find((habit: { name: string }) => habit.name === 'Reading').completedDays;
  }).toContain(2);
  await expect(page.getByRole('checkbox', { name: 'Reading, 2026-11-01', exact: true })).not.toBeChecked();
  await expect(reading).toBeChecked();
  await expect(page.getByRole('table', { name: '2026-11 habit completions' })).toContainText('1 / 30 days');
  await page.getByRole('button', { name: 'Next month' }).click();
  await expect(page.getByLabel('Month', { exact: true })).toHaveValue('2026-12');
  await expect(page.getByText('No synced habits for this month.')).toBeVisible();
  await page.getByRole('button', { name: 'Previous month' }).click();
  await expect(reading).toBeChecked();
  const checkId = randomUUID();
  let habitId = '';
  await expect.poll(async () => {
    const response = await context.request.get('/v1/editable/versions/' + latest.id + '/preview?habitIds=true', { headers });
    if (response.status() === 429) return '';
    expect(response.ok()).toBe(true);
    habitId = (await response.json()).habits.find((habit: { name: string }) => habit.name === 'Reading').id;
    return habitId;
  }).not.toBe('');
  await expect.poll(async () => (await context.request.post('/v1/editable/versions/' + latest.id + '/habit-check', {
    headers, data: { id: checkId, habitId, date: '2026-11-03', checked: true },
  })).status()).toBe(200);
  await page.clock.fastForward(5 * 60 * 1000);
  await expect(page.getByRole('checkbox', { name: 'Reading, 2026-11-03', exact: true })).toBeChecked();
  const cachedPaths = await page.evaluate(async () => (await Promise.all((await caches.keys()).map(async name =>
    (await (await caches.open(name)).keys()).map(item => new URL(item.url).pathname)))).flat());
  expect(cachedPaths.some(path => path.startsWith('/v1/journal/') || path.startsWith('/v1/editable/'))).toBe(false);
});

test('expenses create labels, edit, delete and restore across offline reloads', async ({ page, context }, testInfo) => {
  await page.goto('/');
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  await context.setOffline(true);
  const expenses = page.getByRole('button', { name: 'Expenses', exact: true });
  await expenses.click();
  await page.getByRole('button', { name: 'Add Expense' }).click();
  await page.getByLabel('Amount (₹)').fill('1,250.75');
  await page.getByLabel('Expense name').fill('Training shoes');
  await expect(page.getByLabel('Date', { exact: true })).toHaveValue(/^\d{4}-\d{2}-\d{2}$/);
  const date = '2024-02-29';
  await page.getByLabel('Date', { exact: true }).fill(date);
  await page.getByRole('button', { name: 'Category · Choose' }).click();
  await page.getByLabel('Search Category').fill('Gym');
  await page.getByRole('button', { name: 'Create "Gym"' }).click();
  await expect(page.getByRole('button', { name: 'Category · Gym' })).toBeVisible();
  await page.getByRole('button', { name: 'Paid From · Choose' }).click();
  await page.getByLabel('Search Paid From').fill('Gift Card');
  await page.getByRole('button', { name: 'Create "Gift Card"' }).click();
  await expect(page.getByRole('button', { name: 'Paid From · Gift Card' })).toBeVisible();
  await page.getByText('Remarks (optional)', { exact: true }).click();
  await page.getByLabel('Expense remarks').fill('Winter training');
  await page.screenshot({ path: testInfo.outputPath('expense-entry.png') });
  await page.getByRole('button', { name: 'Save Expense' }).click();
  await expect(page.getByRole('heading', { name: 'Training shoes' })).toBeVisible();
  await page.reload();
  await expenses.click();
  await page.getByText('Filter Expenses', { exact: true }).click();
  await page.getByLabel('Month', { exact: true }).fill(date.slice(0, 7));
  await expect(page.getByRole('heading', { name: 'Training shoes' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await expect(page.getByLabel('Date', { exact: true })).toHaveValue(date);
  await expect(page.getByLabel('Amount (₹)')).toHaveValue('1250.75');
  await expect(page.getByLabel('Expense remarks')).toHaveValue('Winter training');
  await page.getByLabel('Amount (₹)').fill('0.01');
  await page.getByRole('button', { name: 'Save Expense' }).click();
  await expect(page.locator('.expense-summary strong')).toHaveText('₹0.01');
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: testInfo.outputPath('expense-history.png') });
  await page.getByRole('button', { name: 'View Spending Analysis' }).click();
  await expect(page.getByRole('heading', { name: 'Total expenditure' })).toBeVisible();
  await expect(page.getByText('Gym · ₹0.01 · 100.0%')).toBeVisible();
  await page.getByRole('button', { name: 'Yearly' }).click();
  await expect(page.getByText('Gym · ₹0.01 · 100.0%')).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('expense-analytics.png'), fullPage: true });
  await page.getByLabel('Year (YYYY)').fill('2023');
  await expect(page.getByText('No expenses recorded for this period.')).toBeVisible();
  await page.getByRole('button', { name: 'Back to Expenses' }).click();
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(page.getByRole('alertdialog')).toContainText('Training shoes · ₹0.01');
  await page.getByRole('button', { name: 'Confirm Delete' }).click();
  await expect(page.locator('.expense-summary strong')).toHaveText('₹0.00');
  await page.getByRole('button', { name: 'Recently Deleted' }).click();
  await page.getByRole('button', { name: 'Restore Expense' }).click();
  await page.getByRole('button', { name: 'Show History' }).click();
  await expect(page.locator('.expense-summary strong')).toHaveText('₹0.01');
  if (!await page.getByLabel('Search expense names').isVisible()) {
    await page.getByText('Filter Expenses', { exact: true }).click();
  }
  await page.getByLabel('Search expense names').fill('Other');
  await expect(page.getByRole('heading', { name: 'Training shoes' })).toHaveCount(0);
});

test('expense history pages the selected month and resets after filtering', async ({ page }) => {
  test.slow();
  await page.goto('/');
  await page.getByRole('button', { name: 'Expenses', exact: true }).click();
  async function record(name: string, date: string, category: string) {
    await page.getByRole('button', { name: 'Add Expense' }).click();
    await page.getByLabel('Amount (₹)').fill('1');
    await page.getByLabel('Expense name').fill(name);
    await page.getByLabel('Date', { exact: true }).fill(date);
    await page.getByRole('button', { name: /^Category ·/ }).click();
    await page.getByLabel('Search Category').fill(category);
    await page.getByRole('button', { name: category, exact: true }).click();
    await page.getByRole('button', { name: /^Paid From ·/ }).click();
    await page.getByRole('button', { name: 'Cash', exact: true }).click();
    await page.getByRole('button', { name: 'Save Expense' }).click();
    await expect(page.getByRole('heading', { name: 'Recent Expenses' })).toBeVisible();
  }
  await record('Previous month', '2026-10-31', 'Groceries');
  await record('Early grocery trip', '2026-11-01', 'Groceries');
  for (let day = 2; day <= 21; day++) {
    await record('Transport ' + day, '2026-11-' + String(day).padStart(2, '0'), 'Transport');
  }
  const cards = page.locator('.expense-card');
  await expect(cards).toHaveCount(20);
  await expect(cards.first()).toContainText('Transport 21');
  await expect(cards.last()).toContainText('Transport 2');
  await expect(page.locator('.expense-summary strong')).toHaveText('₹21.00');
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(cards).toHaveCount(1);
  await expect(cards.first()).toContainText('Early grocery trip');
  await expect(page.locator('.expense-summary strong')).toHaveText('₹21.00');
  await page.getByText('Filter Expenses', { exact: true }).click();
  await page.getByLabel('Category filter').selectOption({ label: 'Groceries' });
  await expect(cards).toHaveCount(1);
  await expect(cards.first()).toContainText('Early grocery trip');
  await page.getByLabel('Month', { exact: true }).fill('2026-10');
  await expect(cards).toHaveCount(1);
  await expect(cards.first()).toContainText('Previous month');
});

test('one automatic sync switch controls every module and polling keeps repeating', async ({ page }) => {
  await page.clock.install();
  await page.goto('/');
  await signIn(page);
  await bind(page);
  await expect(page.locator('.sync-status strong')).toHaveText('Up to date');
  const checks = { todos: 0, expenses: 0, workouts: 0, habits: 0 };
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (path === '/v1/sync/pull') checks.todos++;
    if (path === '/v1/expenses/pull') checks.expenses++;
    if (path === '/v1/structured/workouts' && request.method() === 'GET') checks.workouts++;
    if (path === '/v1/editable/versions') checks.habits++;
  });
  for (let poll = 0; poll < 3; poll++) {
    const before = { ...checks };
    await page.clock.fastForward(5 * 60 * 1000);
    for (const key of Object.keys(checks) as (keyof typeof checks)[]) {
      await expect.poll(() => checks[key]).toBeGreaterThan(before[key]);
    }
    await expect(page.locator('.sync-status strong')).toHaveText('Up to date');
  }
  await page.getByLabel('Automatic synchronization').uncheck();
  await page.getByRole('button', { name: 'To-do', exact: true }).click();
  await add(page, 'Held until manual sync');
  const paused = { ...checks };
  await page.clock.fastForward(15 * 60 * 1000);
  expect(checks).toEqual(paused);
  await page.reload();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: 'Synchronization', exact: true }).click();
  await expect(page.getByLabel('Automatic synchronization')).not.toBeChecked();
  await page.getByRole('button', { name: 'Sync now', exact: true }).click();
  await expect(page.locator('.sync-status strong')).toHaveText('Up to date');
  for (const key of Object.keys(checks) as (keyof typeof checks)[]) expect(checks[key]).toBeGreaterThan(paused[key]);
  await page.getByLabel('Automatic synchronization').check();
  await expect(page.locator('.sync-status strong')).toHaveText('Up to date');

  // A failed adapter must allow later adapters to reach the server.
  await page.route('**/v1/sync/pull?**', route => route.fulfill({
    status: 503, contentType: 'application/json', body: '{"code":"UNAVAILABLE"}',
  }));
  const independent = { ...checks };
  await page.getByRole('button', { name: 'Sync now', exact: true }).click();
  await expect(page.locator('.sync-status strong')).toHaveText('Needs attention');
  await expect(page.getByRole('button', { name: 'Sync now', exact: true })).toBeEnabled();
  expect(checks.expenses).toBeGreaterThan(independent.expenses);
  expect(checks.workouts).toBeGreaterThan(independent.workouts);
  expect(checks.habits).toBeGreaterThan(independent.habits);
});
