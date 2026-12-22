import { expect, test } from './test-fixture';
import { menuItem } from '../ui-actions';

const grant = { grantId: '11111111-1111-4111-8111-111111111111', relativePath: '' };

test('explorer colors git ignored, unstaged, staged and untracked entries and inherits ignored directories', async ({ page }) => {
  await page.addInitScript(({ grant }) => {
    let version = 1;
    const ok = (value: unknown) => ({ ok: true, value });
    const entry = (name: string, relativePath: string, kind = 'file') => ({
      id: relativePath, name, kind, ref: { ...grant, relativePath }, isHidden: false,
      isReadOnly: false, revision: 'a'.repeat(64),
    });
    Reflect.set(window, '__TAURI_INTERNALS__', {
      invoke: async (command: string, args: Record<string, unknown>) => {
        switch (command) {
          case 'load_settings': return ok({ schemaVersion: 1, version, revision: 'a'.repeat(64), settings: {}, warning: null, recoveryCopies: [] });
          case 'save_settings': version++; return ok({ version, revision: 'a'.repeat(64) });
          case 'list_font_families': return ok({ families: ['Consolas'], truncated: false });
          case 'load_workspace_settings': return ok({ settings: {}, revision: null, warning: null });
          case 'choose_folder': return ok({ grant, displayName: 'repo' });
          case 'inspect_workspace_root': return ok({ ref: grant, displayName: 'repo', displayPath: 'E:/repo', canonicalIdentity: 'b'.repeat(64) });
          case 'list_directory': {
            const ref = args.ref as { relativePath: string };
            if (ref.relativePath === 'ignored-dir') return ok({ items: [entry('inside.txt', 'ignored-dir/inside.txt')], nextCursor: null });
            return ok({ items: [
              entry('modified.txt', 'modified.txt'), entry('staged.txt', 'staged.txt'),
              entry('new.txt', 'new.txt'), entry('ignored.log', 'ignored.log'),
              entry('ignored-dir', 'ignored-dir', 'directory'),
            ], nextCursor: null });
          }
          case 'git_status': return ok({ available: true, message: null, entries: [
            { rootId: grant.grantId, path: 'modified.txt', index: 'unmodified', worktree: 'modified', conflicted: false, ignored: false, directory: false },
            { rootId: grant.grantId, path: 'staged.txt', index: 'added', worktree: 'unmodified', conflicted: false, ignored: false, directory: false },
            { rootId: grant.grantId, path: 'new.txt', index: 'unmodified', worktree: 'untracked', conflicted: false, ignored: false, directory: false },
            { rootId: grant.grantId, path: 'ignored.log', index: 'unmodified', worktree: 'unmodified', conflicted: false, ignored: true, directory: false },
            { rootId: grant.grantId, path: 'ignored-dir', index: 'unmodified', worktree: 'unmodified', conflicted: false, ignored: true, directory: true },
          ] });
          case 'start_watch': return ok({ watchId: 'git-status-watch' });
          case 'stop_watch': return ok({ stopped: true });
          default: throw new Error(`Unexpected command ${command}`);
        }
      },
    });
  }, { grant });
  await page.goto('/');
  await (await menuItem(page, '打开文件夹')).click();
  await expect(page.getByRole('tree', { name: 'repo 文件树' })).toBeVisible();

  const row = (name: string) => page.getByRole('treeitem', { name, exact: true });
  const color = (name: string) => row(name).locator('.tree-name').evaluate(element => getComputedStyle(element).color);
  await expect(row('modified.txt')).toHaveAttribute('data-git-color', 'unstaged');
  await expect(row('staged.txt')).toHaveAttribute('data-git-color', 'staged');
  await expect(row('new.txt')).toHaveAttribute('data-git-color', 'untracked');
  await expect(row('ignored.log')).toHaveAttribute('data-git-color', 'ignored');
  await expect(row('ignored-dir')).toHaveAttribute('data-git-color', 'ignored');
  expect(await color('modified.txt')).toBe('rgb(196, 43, 28)');
  expect(await color('staged.txt')).toBe('rgb(14, 99, 156)');
  expect(await color('new.txt')).toBe('rgb(22, 128, 60)');
  expect(await color('ignored.log')).toBe('rgb(179, 92, 0)');

  await row('ignored-dir').click();
  const child = page.getByRole('treeitem', { name: 'inside.txt', exact: true });
  await expect(child).toHaveAttribute('data-git-color', 'ignored');
  expect(await child.locator('.tree-name').evaluate(element => getComputedStyle(element).color)).toBe('rgb(179, 92, 0)');
});

test('embedded terminal opens in the workspace root, forwards input and closes its session', async ({ page }) => {
  await page.addInitScript(({ grant }) => {
    const calls: { command: string; args: Record<string, unknown> }[] = [];
    Reflect.set(window, 'terminalCalls', calls);
    let version = 1;
    const ok = (value: unknown) => ({ ok: true, value });
    const entry = (name: string, relativePath: string) => ({
      id: relativePath, name, kind: 'file', ref: { ...grant, relativePath }, isHidden: false,
      isReadOnly: false, revision: 'a'.repeat(64),
    });
    Reflect.set(window, '__TAURI_INTERNALS__', {
      invoke: async (command: string, args: Record<string, unknown>) => {
        calls.push({ command, args });
        switch (command) {
          case 'load_settings': return ok({ schemaVersion: 1, version, revision: 'a'.repeat(64), settings: {}, warning: null, recoveryCopies: [] });
          case 'save_settings': version++; return ok({ version, revision: 'a'.repeat(64) });
          case 'list_font_families': return ok({ families: ['Consolas'], truncated: false });
          case 'load_workspace_settings': return ok({ settings: {}, revision: null, warning: null });
          case 'choose_folder': return ok({ grant, displayName: 'repo' });
          case 'inspect_workspace_root': return ok({ ref: grant, displayName: 'repo', displayPath: 'E:/repo', canonicalIdentity: 'b'.repeat(64) });
          case 'list_directory': return ok({ items: [entry('a.txt', 'a.txt')], nextCursor: null });
          case 'git_status': return ok({ available: true, message: null, entries: [] });
          case 'start_watch': return ok({ watchId: 'terminal-watch' });
          case 'stop_watch': return ok({ stopped: true });
          case 'terminal_open': return ok({ sessionId: args.sessionId, shell: 'PowerShell' });
          case 'terminal_write': return ok({ completed: true });
          case 'terminal_resize': return ok({ completed: true });
          case 'terminal_close': return ok({ completed: true });
          default: throw new Error(`Unexpected command ${command}`);
        }
      },
    });
  }, { grant });

  await page.goto('/');
  await expect(page.getByRole('button', { name: '打开终端', exact: true })).toBeDisabled();
  await (await menuItem(page, '打开文件夹')).click();
  await expect(page.getByRole('tree', { name: 'repo 文件树' })).toBeVisible();
  await page.getByRole('button', { name: '打开终端', exact: true }).click();

  const panel = page.getByRole('region', { name: '终端', exact: true });
  await expect(panel).toBeVisible();
  await expect(panel).toContainText('repo · PowerShell');
  await expect(page.locator('.terminal-container .xterm')).toBeVisible();
  await expect(panel.getByRole('button', { name: '重新启动', exact: true })).toHaveCount(0);
  await expect(panel.getByRole('button', { name: '关闭终端', exact: true })).toHaveText('×');
  const panelBox = await panel.boundingBox();
  const sidebarBox = await page.getByRole('complementary', { name: '资源管理器', exact: true }).boundingBox();
  expect(panelBox).not.toBeNull();
  expect(sidebarBox).not.toBeNull();
  expect(panelBox!.x).toBeLessThanOrEqual(sidebarBox!.x + 1);
  expect(Math.round(panelBox!.x + panelBox!.width)).toBeGreaterThanOrEqual(1190);
  expect(Math.round(panelBox!.height)).toBe(240);

  const resizer = page.getByRole('separator', { name: '调整终端高度', exact: true });
  await expect(resizer).toBeVisible();
  const resizerBox = await resizer.boundingBox();
  expect(resizerBox).not.toBeNull();
  await page.mouse.move(resizerBox!.x + resizerBox!.width / 2, resizerBox!.y + resizerBox!.height / 2);
  await page.mouse.down();
  await page.mouse.move(resizerBox!.x + resizerBox!.width / 2, resizerBox!.y - 80, { steps: 5 });
  await page.mouse.up();
  await expect.poll(async () => Math.round((await panel.boundingBox())!.height)).toBeGreaterThan(300);
  await resizer.focus();
  await page.keyboard.press('Home');
  await expect.poll(async () => Math.round((await panel.boundingBox())!.height)).toBe(120);
  await expect.poll(async () => {
    const calls = await page.evaluate(() => Reflect.get(window, 'terminalCalls') as { command: string; args: Record<string, unknown> }[]);
    return calls.filter(call => call.command === 'terminal_open').length;
  }).toBe(1);
  const openCall = (await page.evaluate(() => Reflect.get(window, 'terminalCalls') as { command: string; args: Record<string, unknown> }[]))
    .find(call => call.command === 'terminal_open');
  expect(openCall?.args).toMatchObject({ root: grant });
  expect(String(openCall?.args.sessionId)).toMatch(/^[0-9a-f-]{36}$/);

  await page.locator('.terminal-container .xterm-helper-textarea').focus();
  await page.keyboard.type('echo hi');
  await page.keyboard.press('Enter');
  await expect.poll(async () => {
    const calls = await page.evaluate(() => Reflect.get(window, 'terminalCalls') as { command: string; args: Record<string, unknown> }[]);
    return calls.filter(call => call.command === 'terminal_write').map(call => String(call.args.data)).join('');
  }).toContain('echo hi\r');

  await panel.getByRole('button', { name: '关闭终端', exact: true }).click();
  await expect(panel).toHaveCount(0);
  await expect.poll(async () => {
    const calls = await page.evaluate(() => Reflect.get(window, 'terminalCalls') as { command: string; args: Record<string, unknown> }[]);
    return calls.filter(call => call.command === 'terminal_close').length;
  }).toBeGreaterThan(0);
});
