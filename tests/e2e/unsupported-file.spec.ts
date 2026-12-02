import { expect, test } from './test-fixture';

test('Web mock opens unsupported file types in a read-only tab without dialogs or preview choices', async ({ page }) => {
  await page.addInitScript(() => {
    const calls: { command: string; args: Record<string, unknown> }[] = [];
    Reflect.set(window, 'unsupportedCalls', calls);
    Reflect.set(window, '__TAURI_INTERNALS__', {
      invoke: async (command: string, args: Record<string, unknown> = {}) => {
        calls.push({ command, args });
        if (command === 'choose_files') {
          return { ok: true, value: { grants: [{ grantId: 'fixture-grant', relativePath: 'quarterly.xlsx' }], failures: [] } };
        }
        if (command === 'open_document') {
          return { ok: true, value: {
            documentId: '22222222-2222-4222-8222-222222222222',
            ref: { grantId: 'fixture-grant', relativePath: 'quarterly.xlsx' },
            metadata: { displayPath: 'E:\\fixtures\\季度报表.xlsx', sizeBytes: 4096,
              modifiedAt: '2026-12-02T00:00:00Z', isReadOnly: false, diskRevision: 'b'.repeat(64) },
            format: { encoding: 'binary', bom: 'none', lineEnding: 'lf' }, warnings: [],
            mode: 'unsupported-readonly', content: { kind: 'unsupported' },
          } };
        }
        if (command === 'release_document') return { ok: true, value: { released: true } };
        throw new Error(`Unexpected command in unsupported-file mock: ${command}`);
      },
    });
  });
  await page.goto('/');
  await page.getByRole('button', { name: '打开文件', exact: true }).click();

  const tab = page.getByRole('tab', { name: /季度报表\.xlsx/ });
  await expect(tab).toBeVisible();
  await expect(tab).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('.unsupported-file-view')).toBeVisible();
  await expect(page.getByRole('heading', { name: '不支持此类文件类型', exact: true })).toBeVisible();
  await expect(page.locator('.unsupported-file-view')).toContainText('4.0 KB');
  await expect(page.locator('.unsupported-file-view')).toContainText('请使用对应的应用程序打开');
  await expect(page.locator('dialog.notice-dialog')).toHaveCount(0);
  await expect(page.locator('.preview-choice')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /只读试开/ })).toHaveCount(0);
  await expect(page.locator('.cm-content')).toHaveCount(0);
  await expect(page.getByRole('button', { name: '保存', exact: true })).toBeDisabled();

  const calls = await page.evaluate(() => Reflect.get(window, 'unsupportedCalls') as { command: string; args: Record<string, unknown> }[]);
  expect(calls.filter(call => call.command === 'open_document')).toEqual([{ command: 'open_document', args: { ref: { grantId: 'fixture-grant', relativePath: 'quarterly.xlsx' } } }]);
});
