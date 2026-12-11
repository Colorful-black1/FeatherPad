import { expect, it, vi } from 'vitest';
import type { FileRef, ResultEnvelope } from '../../shared/contracts/files';
import type { InspectedRoot } from '../../bridge/workspace';
import { WorkspaceStore, type WorkspaceRoot } from './store';
import { hydrateRestoredRoots, WorkspaceRoots } from './roots';

it('retains roots after cancelled selection, failed inspection or failed revocation and remaps only successful removal', async () => {
  const root: WorkspaceRoot = { grant: { grantId: 'first', relativePath: '' } as FileRef, displayName: 'first' };
  const store = new WorkspaceStore(async () => ({ ok: true, value: { items: [], nextCursor: null } }));
  store.setRoot(root);
  const remap = vi.fn();
  const failed = { ok: false as const, error: { code: 'CONFLICT' as const, message: 'Controlled failure', retryable: false } };
  let inspection: ResultEnvelope<InspectedRoot> = failed;
  let revocation: ResultEnvelope<{ renamedDocuments: [] }> = failed;
  const releaseRoot = vi.fn(async () => revocation);
  const roots = new WorkspaceRoots(store, remap, { inspectRoot: async () => inspection, releaseRoot },
    async () => ({ ok: true, value: { grant: null, displayName: null } }));
  expect(await roots.chooseRoot()).toEqual({ ok: true, value: null });
  const next = { grant: { grantId: 'second', relativePath: '' } as FileRef, displayName: 'second' };
  expect((await roots.openRoot(next)).ok).toBe(false); expect(releaseRoot).not.toHaveBeenCalled();
  inspection = { ok: true, value: { ref: next.grant, displayName: 'second', displayPath: 'E:/second', canonicalIdentity: 'a'.repeat(64) } };
  expect((await roots.openRoot(next)).ok).toBe(false); expect(store.getSnapshot().roots).toEqual([root]); expect(remap).not.toHaveBeenCalled();
  revocation = { ok: true, value: { renamedDocuments: [] } };
  expect((await roots.openRoot(next)).ok).toBe(true);
  expect(store.getSnapshot().roots[0]?.grant).toEqual(next.grant); expect(remap).toHaveBeenCalledWith([]);
});

it('hydrates restored root paths while preserving labels and warns without blocking other roots', async () => {
  const store = new WorkspaceStore(async () => ({ ok: true, value: { items: [], nextCursor: null } }));
  const first = { grant: { grantId: 'first', relativePath: '' } as FileRef, displayName: 'workspace' };
  const second = { grant: { grantId: 'second', relativePath: '' } as FileRef, displayName: 'second' };
  store.setRoot(first); store.addRoot(second);
  const inspectRoot = vi.fn(async (root: FileRef): Promise<ResultEnvelope<InspectedRoot>> =>
    root.grantId === 'first'
      ? { ok: true, value: { ref: root, displayName: 'first', displayPath: 'E:/first',
        canonicalIdentity: 'a'.repeat(64) } }
      : { ok: false, error: { code: 'NOT_FOUND', message: 'Controlled failure', retryable: false } });
  const warnings = await hydrateRestoredRoots(store, { inspectRoot });
  expect(inspectRoot).toHaveBeenCalledTimes(2);
  expect(store.getSnapshot().roots[0]).toMatchObject({ displayName: 'workspace', displayPath: 'E:/first' });
  expect(store.getSnapshot().root).toMatchObject({ displayName: 'second' });
  expect(warnings).toEqual(['工作区“second”的绝对路径未能恢复：Controlled failure']);
});
