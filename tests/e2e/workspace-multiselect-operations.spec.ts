import { menuItem } from '../ui-actions';
import { expect, test, type Page } from './test-fixture';

async function openTree(page: Page, initialSettings: Record<string, unknown> = {}) {
  await page.addInitScript((initialSettings: Record<string, unknown>) => {
    const grant = { grantId: 'multi-operations-grant', relativePath: '' };
    const entry = (name: string, kind: 'file' | 'directory' = 'file', relativePath = name) => ({
      id: relativePath, name, kind, ref: { ...grant, relativePath },
      isHidden: false, isReadOnly: false, revision: 'a'.repeat(64),
    });
    const records: Record<string, ReturnType<typeof entry>[]> = {
      '': [entry('alpha.txt'), entry('beta.txt'), entry('gamma.txt'), entry('target', 'directory')],
      target: [],
    };
    const calls: { command: string; args: Record<string, unknown> }[] = [];
    Reflect.set(window, 'multiOperationCalls', calls);
    const ok = (value: unknown) => ({ ok: true, value });
    Reflect.set(window, '__TAURI_INTERNALS__', { invoke: async (command: string, args: Record<string, unknown>) => {
      calls.push({ command, args });
      if (command === 'load_settings') return ok({ schemaVersion: 1, version: 1, revision: 'a'.repeat(64), settings: initialSettings, warning: null });
      if (command === 'load_workspace_settings') return ok({ settings: {}, revision: null, warning: null });
      if (command === 'choose_folder') return ok({ grant, displayName: 'multi-operations' });
      if (command === 'inspect_workspace_root') return ok({ ref: grant, displayName: 'multi-operations',
        displayPath: 'E:/multi-operations', canonicalIdentity: 'c'.repeat(64) });
      if (command === 'list_directory') {
        const ref = args.ref as { relativePath: string };
        return ok({ items: [...(records[ref.relativePath] ?? [])], nextCursor: null });
      }
      if (command === 'open_document') {
        const ref = args.ref as { grantId: string; relativePath: string };
        const name = ref.relativePath.split('/').at(-1)!;
        return ok({ documentId: ref.relativePath, canonicalIdentity: 'd'.repeat(64), ref,
          metadata: { displayPath: `E:/multi-operations/${ref.relativePath}`,
          sizeBytes: 4, modifiedAt: '2026-12-07T00:00:00Z', isReadOnly: false, diskRevision: 'a'.repeat(64) },
        format: { encoding: 'utf-8', bom: 'none', lineEnding: 'lf' }, warnings: [], mode: 'normal',
        content: { kind: 'text', text: name, newlineMap: { documentVersion: 0, endings: [] } } });
      }
      if (command === 'choose_files') {
        return ok({ grants: [{ grantId: 'external-grant', relativePath: 'alpha.txt' }], failures: [] });
      }
      if (command === 'get_trash_impact') {
        const request = args as { ref: { relativePath: string } };
        const parent = request.ref.relativePath.split('/').slice(0, -1).join('/');
        const found = records[parent]?.find(item => item.ref.relativePath === request.ref.relativePath);
        if (!found) return { ok: false, error: { code: 'NOT_FOUND', message: '项目已不存在', retryable: false } };
        return ok({ ref: found.ref, displayPath: `E:/multi-operations/${found.ref.relativePath}`,
          kind: found.kind, revision: found.revision, identity: 'b'.repeat(64), affectedDocuments: [] });
      }
      if (command === 'trash_entry') {
        const request = args as { ref: { relativePath: string }; requestId: string; affectedDocumentIds: string[] };
        if (Reflect.get(window, 'multiTrashFailure') === request.ref.relativePath) {
          return { ok: false, error: { code: 'TRASH_UNAVAILABLE', message: '受控回收失败', retryable: false } };
        }
        const parent = request.ref.relativePath.split('/').slice(0, -1).join('/');
        records[parent] = (records[parent] ?? []).filter(item => item.ref.relativePath !== request.ref.relativePath);
        return ok({ trashed: true, receiptId: request.requestId, missingDocumentIds: request.affectedDocumentIds, drafts: [] });
      }
      if (command === 'transfer_entry') {
        const source = args.source as { grantId: string; relativePath: string };
        const target = args.targetParent as { relativePath: string };
        const mode = args.mode as 'copy' | 'move';
        const sourceParent = source.relativePath.split('/').slice(0, -1).join('/');
        const sourceEntry = records[sourceParent]?.find(item => item.ref.relativePath === source.relativePath);
        if (!sourceEntry) return { ok: false, error: { code: 'NOT_FOUND', message: '来源不存在', retryable: false } };
        const name = source.relativePath.split('/').at(-1)!;
        const moved = entry(name, sourceEntry.kind, `${target.relativePath}/${name}`);
        if (mode === 'move') {
          records[sourceParent] = (records[sourceParent] ?? []).filter(item => item.ref.relativePath !== source.relativePath);
        }
        records[target.relativePath] = [...(records[target.relativePath] ?? []).filter(item => item.ref.relativePath !== moved.ref.relativePath), moved];
        return ok({ entry: moved, renamedDocuments: [], mode, sourceRemoved: mode === 'move' });
      }
      if (command === 'start_watch') return ok({ watchId: 'multi-operations-watch' });
      if (command === 'stop_watch') return ok({ stopped: true });
      throw new Error(`Unexpected command ${command}`);
    } });
  }, initialSettings);
  await page.goto('/');
  await (await menuItem(page, '打开文件夹')).click();
  const tree = page.locator('[data-workspace-tree]');
  await expect(tree.getByRole('treeitem')).toHaveCount(4);
  return tree;
}

function commandCount(page: Page, command: string) {
  return page.evaluate(name => (Reflect.get(window, 'multiOperationCalls') as { command: string }[])
    .filter(call => call.command === name).length, command);
}

test('Web mock: multi-selected Delete sends every selected item to the trash once', async ({ page }) => {
  const tree = await openTree(page);
  const alpha = tree.getByRole('treeitem', { name: 'alpha.txt', exact: true });
  const gamma = tree.getByRole('treeitem', { name: 'gamma.txt', exact: true });
  await alpha.click({ modifiers: ['Control'] });
  await gamma.click({ modifiers: ['Control'] });
  await expect(tree.locator('[role="treeitem"][aria-selected="true"]')).toHaveCount(2);
  await gamma.press('Delete');
  const dialog = page.getByRole('dialog', { name: '移至回收站' });
  await expect(dialog).toContainText('将 2 个项目');
  await dialog.getByRole('button', { name: '移至回收站', exact: true }).click();
  await expect(dialog).not.toBeVisible();
  await expect(alpha).toHaveCount(0);
  await expect(gamma).toHaveCount(0);
  await expect(tree.getByRole('treeitem', { name: 'beta.txt', exact: true })).toBeVisible();
  expect(await commandCount(page, 'trash_entry')).toBe(2);
});

test('Web mock: a right-click menu on a selected row acts on the whole selection', async ({ page }) => {
  const tree = await openTree(page);
  const alpha = tree.getByRole('treeitem', { name: 'alpha.txt', exact: true });
  const gamma = tree.getByRole('treeitem', { name: 'gamma.txt', exact: true });
  await alpha.click({ modifiers: ['Control'] });
  await gamma.click({ modifiers: ['Control'] });
  await gamma.click({ button: 'right' });
  await page.getByRole('menuitem', { name: '移至回收站', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '移至回收站' });
  await expect(dialog).toContainText('将 2 个项目');
  await dialog.getByRole('button', { name: '移至回收站', exact: true }).click();
  await expect(dialog).not.toBeVisible();
  await expect(alpha).toHaveCount(0);
  await expect(gamma).toHaveCount(0);
  expect(await commandCount(page, 'trash_entry')).toBe(2);
});

test('Web mock: multi-delete reports partial failure and keeps the failed item', async ({ page }) => {
  const tree = await openTree(page);
  const alpha = tree.getByRole('treeitem', { name: 'alpha.txt', exact: true });
  const gamma = tree.getByRole('treeitem', { name: 'gamma.txt', exact: true });
  await alpha.click({ modifiers: ['Control'] });
  await gamma.click({ modifiers: ['Control'] });
  await page.evaluate(() => { Reflect.set(window, 'multiTrashFailure', 'gamma.txt'); });
  await gamma.press('Delete');
  const dialog = page.getByRole('dialog', { name: '移至回收站' });
  await dialog.getByRole('button', { name: '移至回收站', exact: true }).click();
  await expect(dialog).toContainText('已成功 1 项，失败 1 项');
  await expect(alpha).toHaveCount(0);
  await expect(gamma).toHaveCount(1);
  await dialog.getByRole('button', { name: '关闭', exact: true }).click();
  await expect(dialog).not.toBeVisible();
});

test('Web mock: right-click copy path writes every selected display path', async ({ page }) => {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  const tree = await openTree(page);
  const alpha = tree.getByRole('treeitem', { name: 'alpha.txt', exact: true });
  const gamma = tree.getByRole('treeitem', { name: 'gamma.txt', exact: true });
  await alpha.click({ modifiers: ['Control'] });
  await gamma.click({ modifiers: ['Control'] });
  await gamma.click({ button: 'right' });
  await page.getByRole('menuitem', { name: '复制路径', exact: true }).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toBe('E:/multi-operations/alpha.txt\r\nE:/multi-operations/gamma.txt');
});

test('Web mock: open selected opens every selected file', async ({ page }) => {
  const tree = await openTree(page);
  const alpha = tree.getByRole('treeitem', { name: 'alpha.txt', exact: true });
  const gamma = tree.getByRole('treeitem', { name: 'gamma.txt', exact: true });
  await alpha.click({ modifiers: ['Control'] });
  await gamma.click({ modifiers: ['Control'] });
  await gamma.click({ button: 'right' });
  await page.getByRole('menuitem', { name: '打开所选 2 个文件', exact: true }).click();
  await expect(page.getByRole('tab')).toHaveCount(2);
  await expect(page.getByRole('tab', { name: 'alpha.txt', exact: true })).toBeVisible();
  await expect(page.getByRole('tab', { name: 'gamma.txt', exact: true })).toBeVisible();
});

test('Web mock: an externally opened file inside the workspace can be located', async ({ page }) => {
  const tree = await openTree(page);
  await page.getByRole('button', { name: '打开文件', exact: true }).click();
  await expect(page.getByRole('tab', { name: 'alpha.txt', exact: true })).toBeVisible();
  const alpha = tree.getByRole('treeitem', { name: 'alpha.txt', exact: true });
  const locate = page.getByRole('button', { name: '定位当前文件', exact: true });
  await expect(locate).toBeEnabled();
  await expect(locate).toHaveAttribute('title', '定位当前文件');
  await expect(alpha).toHaveAttribute('aria-current', 'page');
  await expect(alpha).toHaveAttribute('aria-selected', 'false');
  await locate.click();
  await expect(alpha).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('tab', { name: 'alpha.txt', exact: true })).toHaveAttribute('aria-selected', 'true');
});

test('Web mock: switching top tabs moves the tree highlight to the active file', async ({ page }) => {
  const tree = await openTree(page);
  const alpha = tree.getByRole('treeitem', { name: 'alpha.txt', exact: true });
  const gamma = tree.getByRole('treeitem', { name: 'gamma.txt', exact: true });
  await alpha.click();
  await gamma.click();
  await expect(page.getByRole('tab', { name: 'gamma.txt', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(gamma).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('tab', { name: 'alpha.txt', exact: true }).click();
  await expect(alpha).toHaveAttribute('aria-current', 'page');
  await expect(alpha).toHaveAttribute('aria-selected', 'false');
  await expect(gamma).toHaveAttribute('aria-selected', 'false');
  await expect(tree.locator('[role="treeitem"][aria-selected="true"]')).toHaveCount(0);
  const currentBackground = await alpha.evaluate(element => getComputedStyle(element).backgroundColor);
  const staleBackground = await gamma.evaluate(element => getComputedStyle(element).backgroundColor);
  expect(currentBackground).not.toBe('rgba(0, 0, 0, 0)');
  expect(staleBackground).toBe('rgba(0, 0, 0, 0)');
  expect(await alpha.evaluate(element => getComputedStyle(element).boxShadow)).not.toBe('none');
  await page.getByRole('button', { name: '定位当前文件', exact: true }).click();
  await expect(alpha).toHaveAttribute('aria-selected', 'true');
  await expect(gamma).toHaveAttribute('aria-selected', 'false');
  await expect(tree.locator('[role="treeitem"][aria-selected="true"]')).toHaveCount(1);
});

test('Web mock: explorer auto locate selects the active workspace file only when enabled', async ({ page }) => {
  const tree = await openTree(page, { explorerAutoLocate: true });
  await page.getByRole('button', { name: '打开文件', exact: true }).click();
  await expect(page.getByRole('tab', { name: 'alpha.txt', exact: true })).toBeVisible();
  const alpha = tree.getByRole('treeitem', { name: 'alpha.txt', exact: true });
  await expect(alpha).toHaveAttribute('aria-current', 'page');
  await expect(alpha).toHaveAttribute('aria-selected', 'true');
});

test('Web mock: keyboard selection supports Shift range, Ctrl+A and Escape', async ({ page }) => {
  const tree = await openTree(page);
  const alpha = tree.getByRole('treeitem', { name: 'alpha.txt', exact: true });
  await alpha.click({ modifiers: ['Control'] });
  await page.keyboard.press('Shift+ArrowDown');
  await expect(tree.locator('[role="treeitem"][aria-selected="true"]')).toHaveCount(2);
  await page.keyboard.press('Control+a');
  await expect(tree.locator('[role="treeitem"][aria-selected="true"]')).toHaveCount(4);
  await page.keyboard.press('Escape');
  await expect(tree.locator('[role="treeitem"][aria-selected="true"]')).toHaveCount(0);
});

test('Web mock: copying multiple selected entries uses batch copy transfer', async ({ page }) => {
  const tree = await openTree(page);
  const alpha = tree.getByRole('treeitem', { name: 'alpha.txt', exact: true });
  const gamma = tree.getByRole('treeitem', { name: 'gamma.txt', exact: true });
  const target = tree.getByRole('treeitem', { name: 'target', exact: true });
  await alpha.click({ modifiers: ['Control'] });
  await gamma.click({ modifiers: ['Control'] });
  await page.keyboard.press('Control+c');
  await target.click();
  await expect(target).toHaveAttribute('aria-expanded', 'true');
  await page.keyboard.press('Control+v');
  await expect.poll(() => commandCount(page, 'transfer_entry')).toBe(2);
  await expect(tree.getByRole('treeitem', { name: 'alpha.txt', exact: true })).toHaveCount(2);
  await expect(tree.getByRole('treeitem', { name: 'gamma.txt', exact: true })).toHaveCount(2);
});

test('Web mock: cutting a selected entry pastes with the move confirmation', async ({ page }) => {
  const tree = await openTree(page);
  const beta = tree.getByRole('treeitem', { name: 'beta.txt', exact: true });
  const target = tree.getByRole('treeitem', { name: 'target', exact: true });
  await beta.click({ modifiers: ['Control'] });
  await page.keyboard.press('Control+x');
  await target.click();
  await page.keyboard.press('Control+v');
  const dialog = page.getByRole('dialog', { name: '移动文件', exact: true });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: '确认移动', exact: true }).click();
  await expect(dialog).not.toBeVisible();
  await expect(tree.locator('[role="treeitem"][data-tree-parent=""]', { hasText: 'beta.txt' })).toHaveCount(0);
  await expect(target).toHaveAttribute('aria-expanded', 'true');
  await expect(tree.locator('[role="treeitem"][data-tree-parent="target"]', { hasText: 'beta.txt' })).toHaveCount(1);
});
