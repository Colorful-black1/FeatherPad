import { menuItem } from '../ui-actions';
import { expect, test } from './test-fixture';

async function openTree(page: Parameters<typeof menuItem>[0]) {
  await page.goto('/');
  await (await menuItem(page, '打开文件夹')).click();
  const tree = page.locator('[data-workspace-tree]');
  await expect(tree.getByRole('treeitem')).toHaveCount(4);
  return tree;
}

test('Web mock: Ctrl-click toggles tree rows without opening files', async ({ page }) => {
  await page.addInitScript(() => {
    const grant = { grantId: '11111111-1111-4111-8111-111111111111', relativePath: '' };
    const entry = (name: string, kind: 'file' | 'directory') => ({
      id: `${kind}-${name}`, name, kind, ref: { ...grant, relativePath: name },
      isHidden: false, isReadOnly: false, revision: 'a'.repeat(64),
    });
    const items = [entry('alpha.txt', 'file'), entry('beta.txt', 'file'), entry('charlie.txt', 'file'), entry('target', 'directory')];
    Reflect.set(window, '__TAURI_INTERNALS__', { invoke: async (command: string) => {
      const ok = (value: unknown) => ({ ok: true, value });
      switch (command) {
        case 'load_settings': return ok({ schemaVersion: 1, version: 1, revision: 'a'.repeat(64), settings: {}, warning: null });
        case 'load_workspace_settings': return ok({ settings: {}, revision: null, warning: null });
        case 'choose_folder': return ok({ grant, displayName: 'multi-select' });
        case 'inspect_workspace_root': return ok({ ref: grant, displayName: 'multi-select',
          displayPath: 'E:/multi-select', canonicalIdentity: 'b'.repeat(64) });
        case 'list_directory': return ok({ items, nextCursor: null });
        case 'start_watch': return ok({ watchId: 'multi-select-watch' });
        case 'stop_watch': return ok({ stopped: true });
        default: throw new Error(`Unexpected command ${command}`);
      }
    } });
  });
  const tree = await openTree(page);
  const alpha = tree.getByRole('treeitem', { name: 'alpha.txt', exact: true });
  const beta = tree.getByRole('treeitem', { name: 'beta.txt', exact: true });
  const charlie = tree.getByRole('treeitem', { name: 'charlie.txt', exact: true });

  await alpha.click({ modifiers: ['Control'] });
  await charlie.click({ modifiers: ['Control'] });
  await expect(alpha).toHaveAttribute('aria-selected', 'true');
  await expect(charlie).toHaveAttribute('aria-selected', 'true');
  await expect(beta).toHaveAttribute('aria-selected', 'false');
  await expect(tree.locator('[role="treeitem"][aria-selected="true"]')).toHaveCount(2);

  await charlie.click({ modifiers: ['Control'] });
  await expect(charlie).toHaveAttribute('aria-selected', 'false');
  await expect(alpha).toHaveAttribute('aria-selected', 'true');

  await charlie.click({ modifiers: ['Control'] });
  await expect(tree.locator('[role="treeitem"][aria-selected="true"]')).toHaveCount(2);
});

test('Web mock: Shift-click selects the visible range from the anchor', async ({ page }) => {
  await page.addInitScript(() => {
    const grant = { grantId: '22222222-2222-4222-8222-222222222222', relativePath: '' };
    const entry = (name: string, kind: 'file' | 'directory') => ({
      id: `${kind}-${name}`, name, kind, ref: { ...grant, relativePath: name },
      isHidden: false, isReadOnly: false, revision: 'a'.repeat(64),
    });
    const items = [entry('alpha.txt', 'file'), entry('beta.txt', 'file'), entry('charlie.txt', 'file'), entry('target', 'directory')];
    Reflect.set(window, '__TAURI_INTERNALS__', { invoke: async (command: string) => {
      const ok = (value: unknown) => ({ ok: true, value });
      switch (command) {
        case 'load_settings': return ok({ schemaVersion: 1, version: 1, revision: 'a'.repeat(64), settings: {}, warning: null });
        case 'load_workspace_settings': return ok({ settings: {}, revision: null, warning: null });
        case 'choose_folder': return ok({ grant, displayName: 'range-select' });
        case 'inspect_workspace_root': return ok({ ref: grant, displayName: 'range-select',
          displayPath: 'E:/range-select', canonicalIdentity: 'c'.repeat(64) });
        case 'list_directory': return ok({ items, nextCursor: null });
        case 'start_watch': return ok({ watchId: 'range-watch' });
        case 'stop_watch': return ok({ stopped: true });
        default: throw new Error(`Unexpected command ${command}`);
      }
    } });
  });
  const tree = await openTree(page);
  const alpha = tree.getByRole('treeitem', { name: 'alpha.txt', exact: true });
  const beta = tree.getByRole('treeitem', { name: 'beta.txt', exact: true });
  const charlie = tree.getByRole('treeitem', { name: 'charlie.txt', exact: true });
  const target = tree.getByRole('treeitem', { name: 'target', exact: true });

  await alpha.click({ modifiers: ['Shift'] });
  await expect(tree.locator('[role="treeitem"][aria-selected="true"]')).toHaveCount(1);
  await charlie.click({ modifiers: ['Shift'] });
  await expect(alpha).toHaveAttribute('aria-selected', 'true');
  await expect(beta).toHaveAttribute('aria-selected', 'true');
  await expect(charlie).toHaveAttribute('aria-selected', 'true');
  await expect(target).toHaveAttribute('aria-selected', 'false');
});

test('Web mock: moving multiple selected files uses one confirmation and updates the tree', async ({ page }) => {
  await page.addInitScript(() => {
    const grant = { grantId: '33333333-3333-4333-8333-333333333333', relativePath: '' };
    const entry = (name: string, kind: 'file' | 'directory', relativePath = name) => ({
      id: relativePath, name, kind, ref: { ...grant, relativePath },
      isHidden: false, isReadOnly: false, revision: 'a'.repeat(64),
    });
    const records: Record<string, ReturnType<typeof entry>[]> = {
      '': [entry('alpha.txt', 'file'), entry('beta.txt', 'file'), entry('charlie.txt', 'file'), entry('target', 'directory')],
      target: [],
    };
    Reflect.set(window, '__TAURI_INTERNALS__', { invoke: async (command: string, args: Record<string, unknown>) => {
      const ok = (value: unknown) => ({ ok: true, value });
      switch (command) {
        case 'load_settings': return ok({ schemaVersion: 1, version: 1, revision: 'a'.repeat(64), settings: {}, warning: null });
        case 'load_workspace_settings': return ok({ settings: {}, revision: null, warning: null });
        case 'choose_folder': return ok({ grant, displayName: 'multi-move' });
        case 'inspect_workspace_root': return ok({ ref: grant, displayName: 'multi-move',
          displayPath: 'E:/multi-move', canonicalIdentity: 'd'.repeat(64) });
        case 'list_directory': {
          const ref = args.ref as { relativePath: string };
          return ok({ items: [...(records[ref.relativePath] ?? [])], nextCursor: null });
        }
        case 'transfer_entry': {
          const source = args.source as { relativePath: string };
          const targetParent = args.targetParent as { relativePath: string };
          const name = source.relativePath.split('/').at(-1)!;
          const moved = entry(name, 'file', `${targetParent.relativePath}/${name}`);
          records[''] = (records[''] ?? []).filter(item => item.ref.relativePath !== source.relativePath);
          records[targetParent.relativePath] = [...(records[targetParent.relativePath] ?? []), moved];
          return ok({ entry: moved, renamedDocuments: [], mode: args.mode, sourceRemoved: args.mode === 'move' });
        }
        case 'start_watch': return ok({ watchId: 'multi-move-watch' });
        case 'stop_watch': return ok({ stopped: true });
        default: throw new Error(`Unexpected command ${command}`);
      }
    } });
  });
  const tree = await openTree(page);
  const alpha = tree.getByRole('treeitem', { name: 'alpha.txt', exact: true });
  const beta = tree.getByRole('treeitem', { name: 'beta.txt', exact: true });
  const charlie = tree.getByRole('treeitem', { name: 'charlie.txt', exact: true });
  const target = tree.getByRole('treeitem', { name: 'target', exact: true });

  await alpha.click({ modifiers: ['Control'] });
  await charlie.click({ modifiers: ['Control'] });
  await alpha.dragTo(target);
  const dialog = page.getByRole('dialog', { name: '移动 2 个项目', exact: true });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('alpha.txt');
  await expect(dialog).toContainText('charlie.txt');
  await expect(dialog).toContainText('目标文件夹');
  await dialog.getByRole('button', { name: '取消移动', exact: true }).click();
  await expect(dialog).not.toBeVisible();
  await expect(alpha).toBeVisible();
  await expect(charlie).toBeVisible();

  await alpha.dragTo(target);
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: '确认移动', exact: true }).click();
  await expect(dialog).not.toBeVisible();
  await expect(alpha).toHaveCount(0);
  await expect(charlie).toHaveCount(0);
  await expect(beta).toBeVisible();
  await page.waitForTimeout(600);
  await target.click();
  await expect(tree.getByRole('treeitem', { name: 'alpha.txt', exact: true })).toBeVisible();
  await expect(tree.getByRole('treeitem', { name: 'charlie.txt', exact: true })).toBeVisible();
});
