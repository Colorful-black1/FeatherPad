import { EditorState } from '@codemirror/state';
import { describe, expect, it, vi } from 'vitest';
import type {
  DiscardRecoveryRequest, DocumentId, LoadedRecoveryEntry, ResultEnvelope,
  SessionClearResult, SessionSaveResult,
} from '../../shared/contracts/files';
import { DocumentRegistry } from '../editor/documents';
import type { RecoveryCoordinator } from '../editor/recovery';
import { HotExitCoordinator } from './hot-exit';

function recovered(id: DocumentId, version = 2): LoadedRecoveryEntry {
  const text = `draft ${version}`;
  return {
    entry: {
      receiptId: crypto.randomUUID(),
      reason: 'periodic',
      documentId: id,
      bufferVersion: version,
      sourcePath: null,
      sourceRevision: null,
      format: { encoding: 'utf-8', bom: 'none', lineEnding: 'lf' },
      newlineMap: { documentVersion: version, endings: [] },
      bodyBytes: new TextEncoder().encode(text).byteLength,
      bodySha256: 'a'.repeat(64),
      createdAt: '2026-11-02T00:00:00.000Z',
    },
    text,
  };
}

function fixture() {
  const registry = new DocumentRegistry();
  const flushRecovery = vi.fn(async (
    id: DocumentId,
    reason: 'periodic' | 'hot-exit',
  ): Promise<ResultEnvelope<{ durableVersion: number } | null>> => {
    void id;
    void reason;
    return { ok: true, value: null };
  });
  const recovery = {
    start: vi.fn(() => () => {}),
    stop: vi.fn(),
    flush: flushRecovery,
  } as unknown as Pick<RecoveryCoordinator, 'start' | 'stop' | 'flush'>;
  const session = {
    start: vi.fn(() => () => {}),
    stop: vi.fn(),
    flush: vi.fn(async (): Promise<ResultEnvelope<SessionSaveResult>> => ({
      ok: true, value: { saved: true, persistedAt: '2026-11-02T00:00:00Z' },
    })),
    clear: vi.fn(async (): Promise<ResultEnvelope<SessionClearResult>> => ({
      ok: true, value: { cleared: true },
    })),
  };
  const discard = vi.fn(async (request: DiscardRecoveryRequest): Promise<ResultEnvelope<{ documentId: DocumentId; throughVersion: number; discarded: true }>> => ({
    ok: true,
    value: { ...request, discarded: true },
  }));
  const destroy = vi.fn(async () => {});
  const removeWindowSession = vi.fn(
    async (): Promise<ResultEnvelope<{ removed: boolean }>> => ({
      ok: true, value: { removed: true },
    }),
  );
  const countWindows = vi.fn(async () => 2);
  const exitApp = vi.fn(async () => {});
  const coordinator = new HotExitCoordinator(
    registry, recovery, session, discard, destroy, removeWindowSession, countWindows, exitApp,
  );
  return {
    registry, recovery, flushRecovery, session, discard, destroy,
    removeWindowSession, countWindows, exitApp, coordinator,
  };
}

describe('HotExitCoordinator', () => {
  it('freezes input, flushes every dirty document as hot-exit, saves the session and only then closes', async () => {
    const h = fixture();
    const first = crypto.randomUUID() as DocumentId;
    const second = crypto.randomUUID() as DocumentId;
    h.registry.openRecovered(recovered(first));
    h.registry.openRecovered(recovered(second, 3));

    expect((await h.coordinator.prepare()).ok).toBe(true);
    expect(h.flushRecovery.mock.calls.map(call => [call[0], call[1]])).toEqual([
      [first, 'hot-exit'],
      [second, 'hot-exit'],
    ]);
    expect(h.session.flush).toHaveBeenCalledTimes(1);
    expect(h.removeWindowSession).toHaveBeenCalledTimes(1);
    expect(h.countWindows).toHaveBeenCalledTimes(1);
    expect(h.destroy).toHaveBeenCalledTimes(1);
    expect(h.exitApp).not.toHaveBeenCalled();
    expect(h.registry.getDocument(first)?.state.facet(EditorState.readOnly)).toBe(true);
  });

  it('uses the normal window destroy path for the only window', async () => {
    const h = fixture();
    h.countWindows.mockResolvedValueOnce(1);

    expect((await h.coordinator.prepare()).ok).toBe(true);
    expect(h.destroy).toHaveBeenCalledTimes(1);
    expect(h.exitApp).not.toHaveBeenCalled();
    expect(h.coordinator.getSnapshot().phase).toBe('idle');
  });

  it('ends the last-window process when the window destroy acknowledgement stalls', async () => {
    vi.useFakeTimers();
    try {
      const h = fixture();
      h.countWindows.mockResolvedValueOnce(1);
      h.destroy.mockImplementationOnce(() => new Promise<void>(() => {}));

      const pending = h.coordinator.prepare();
      await vi.advanceTimersByTimeAsync(5_000);
      const result = await pending;
      expect(result.ok).toBe(true);
      expect(h.exitApp).toHaveBeenCalledTimes(1);
      expect(h.coordinator.getSnapshot().phase).toBe('idle');
    } finally {
      vi.useRealTimers();
    }
  });

  it('ends the process when a stalled destroy leaves only this window', async () => {
    vi.useFakeTimers();
    try {
      const h = fixture();
      h.countWindows.mockResolvedValueOnce(2).mockResolvedValueOnce(1);
      h.destroy.mockImplementationOnce(() => new Promise<void>(() => {}));

      const pending = h.coordinator.prepare();
      await vi.advanceTimersByTimeAsync(5_000);
      expect((await pending).ok).toBe(true);
      expect(h.countWindows).toHaveBeenCalledTimes(2);
      expect(h.exitApp).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not end the process when the user returns while destroy is timing out', async () => {
    vi.useFakeTimers();
    try {
      const h = fixture();
      h.countWindows.mockResolvedValueOnce(1);
      h.destroy.mockImplementationOnce(() => new Promise<void>(() => {}));

      const pending = h.coordinator.prepare();
      await vi.advanceTimersByTimeAsync(4_000);
      h.coordinator.resume();
      await vi.advanceTimersByTimeAsync(1_000);
      const result = await pending;
      expect(result.ok).toBe(false);
      expect(result.ok ? '' : result.error.code).toBe('CANCELLED');
      expect(h.exitApp).not.toHaveBeenCalled();
      expect(h.coordinator.getSnapshot().phase).toBe('idle');
    } finally {
      vi.useRealTimers();
    }
  });

  it('flushes recovery and session for an update without removing the window session or destroying the window', async () => {
    const h = fixture();
    const id = crypto.randomUUID() as DocumentId;
    h.registry.openRecovered(recovered(id));

    expect((await h.coordinator.prepareForUpdate()).ok).toBe(true);
    expect(h.flushRecovery).toHaveBeenCalledWith(id, 'hot-exit');
    expect(h.session.flush).toHaveBeenCalledTimes(1);
    expect(h.removeWindowSession).not.toHaveBeenCalled();
    expect(h.destroy).not.toHaveBeenCalled();
    expect(h.coordinator.getSnapshot().phase).toBe('idle');
    expect(h.registry.getDocument(id)?.state.facet(EditorState.readOnly)).toBe(true);
  });

  it('resumes editing when an update snapshot cannot be protected', async () => {
    const h = fixture();
    const id = crypto.randomUUID() as DocumentId;
    h.registry.openRecovered(recovered(id));
    h.flushRecovery.mockResolvedValueOnce({
      ok: false,
      error: { code: 'DISK_FULL', message: 'controlled recovery full', retryable: false },
    });

    expect((await h.coordinator.prepareForUpdate()).ok).toBe(false);
    expect(h.session.flush).not.toHaveBeenCalled();
    expect(h.removeWindowSession).not.toHaveBeenCalled();
    expect(h.destroy).not.toHaveBeenCalled();
    expect(h.registry.getDocument(id)?.state.facet(EditorState.readOnly)).toBe(false);
    expect(h.coordinator.getSnapshot().phase).toBe('idle');
  });

  it('stays open and frozen when a snapshot fails, then retries without discarding content', async () => {
    const h = fixture();
    const id = crypto.randomUUID() as DocumentId;
    h.registry.openRecovered(recovered(id));
    h.flushRecovery.mockResolvedValueOnce({
      ok: false,
      error: { code: 'DISK_FULL', message: 'controlled recovery full', retryable: false },
    });

    expect((await h.coordinator.prepare()).ok).toBe(false);
    expect(h.coordinator.getSnapshot()).toMatchObject({
      phase: 'failed',
      failedDocumentIds: [id],
    });
    expect(h.registry.getDocument(id)?.summary).toMatchObject({
      dirty: true,
      hotExitFrozen: true,
    });
    expect(h.session.flush).not.toHaveBeenCalled();
    expect(h.destroy).not.toHaveBeenCalled();

    h.flushRecovery.mockResolvedValueOnce({ ok: true, value: null });
    expect((await h.coordinator.prepare()).ok).toBe(true);
    expect(h.destroy).toHaveBeenCalledTimes(1);
  });

  it('writes version tombstones and clears the session before an explicit discard exit', async () => {
    const h = fixture();
    const id = crypto.randomUUID() as DocumentId;
    h.registry.openRecovered(recovered(id, 7));

    expect((await h.coordinator.discardAndExit()).ok).toBe(true);
    expect(h.discard).toHaveBeenCalledWith({ documentId: id, throughVersion: 7 });
    expect(h.session.clear).toHaveBeenCalledTimes(1);
    expect(h.destroy).toHaveBeenCalledTimes(1);
    expect(h.session.flush).not.toHaveBeenCalled();
  });

  it('resumes editing and periodic protection when the user stays after a failure', async () => {
    const h = fixture();
    const id = crypto.randomUUID() as DocumentId;
    h.registry.openRecovered(recovered(id));
    h.flushRecovery.mockResolvedValueOnce({
      ok: false,
      error: { code: 'IPC_UNAVAILABLE', message: 'controlled unavailable', retryable: true },
    });
    await h.coordinator.prepare();
    h.coordinator.resume();
    expect(h.registry.getDocument(id)?.summary.hotExitFrozen).toBe(false);
    expect(h.registry.getDocument(id)?.state.facet(EditorState.readOnly)).toBe(false);
    expect(h.recovery.start).toHaveBeenCalledTimes(1);
    expect(h.session.start).toHaveBeenCalledTimes(1);
    expect(h.coordinator.getSnapshot().phase).toBe('idle');
  });

  it.each(['discard-unknown', 'clear-failed', 'destroy-failed'] as const)(
    'retains content and advances the recovery generation after %s', async failure => {
      const h = fixture();
      const id = crypto.randomUUID() as DocumentId;
      h.registry.openRecovered(recovered(id, 7));
      if (failure === 'discard-unknown') h.discard.mockRejectedValueOnce(new Error('lost reply'));
      if (failure === 'clear-failed') vi.spyOn(h.session, 'clear').mockResolvedValueOnce({
        ok: false, error: { code: 'DISK_FULL', message: 'session clear failed', retryable: false },
      });
      if (failure === 'destroy-failed') h.destroy.mockRejectedValueOnce(new Error('window remains'));
      expect((await h.coordinator.discardAndExit()).ok).toBe(false);
      expect(h.registry.getDocument(id)?.summary).toMatchObject({
        version: 8, dirty: true, recoveryProtected: false, hotExitFrozen: true,
      });
      expect(h.registry.getDocument(id)?.state.facet(EditorState.readOnly)).toBe(true);
      expect(h.registry.getDocument(id)?.state.doc.toString()).toBe('draft 7');
      expect(h.registry.captureRecovery(id)).toMatchObject({ ok: true, value: {
        documentVersion: 8, text: 'draft 7', newlineMap: { documentVersion: 8, endings: [] },
      } });
      h.coordinator.resume();
      expect(h.registry.getDocument(id)?.state.facet(EditorState.readOnly)).toBe(false);
    },
  );

  it('refuses an exit when a nominally successful flush left the dirty version unprotected', async () => {
    const h = fixture();
    const id = h.registry.createUntitled();
    const document = h.registry.getDocument(id)!;
    h.registry.commit(id, [document.state.update({ changes: { from: 0, insert: 'new draft' } })]);
    expect((await h.coordinator.prepare()).ok).toBe(false);
    expect(h.destroy).not.toHaveBeenCalled();
    expect(h.session.flush).not.toHaveBeenCalled();
    expect(h.registry.getDocument(id)?.state.doc.toString()).toBe('new draft');
  });

  it('keeps the window open and frozen when current-window session removal is not confirmed', async () => {
    const h = fixture();
    const id = crypto.randomUUID() as DocumentId;
    h.registry.openRecovered(recovered(id));
    h.removeWindowSession.mockResolvedValueOnce({
      ok: false,
      error: { code: 'IPC_UNAVAILABLE', message: 'session cleanup unavailable', retryable: true },
    });

    expect((await h.coordinator.prepare()).ok).toBe(false);
    expect(h.session.flush).toHaveBeenCalledTimes(1);
    expect(h.destroy).not.toHaveBeenCalled();
    expect(h.registry.getDocument(id)?.summary.hotExitFrozen).toBe(true);
    expect(h.coordinator.getSnapshot().phase).toBe('failed');
  });

  it('retries the hot exit when a native close request arrives after a failure', async () => {
    const h = fixture();
    const id = crypto.randomUUID() as DocumentId;
    h.registry.openRecovered(recovered(id));
    h.flushRecovery.mockResolvedValueOnce({
      ok: false,
      error: { code: 'IPC_UNAVAILABLE', message: 'controlled unavailable', retryable: true },
    });

    expect((await h.coordinator.prepare()).ok).toBe(false);
    const flushesBefore = h.flushRecovery.mock.calls.length;
    h.flushRecovery.mockResolvedValueOnce({ ok: true, value: null });
    expect((await h.coordinator.requestClose()).ok).toBe(true);
    expect(h.flushRecovery).toHaveBeenCalledTimes(flushesBefore + 1);
    expect(h.destroy).toHaveBeenCalledTimes(1);
    expect(h.coordinator.getSnapshot().phase).toBe('idle');
  });

  it('invalidates a pending exit when the user returns to the editor', async () => {
    const h = fixture();
    const id = crypto.randomUUID() as DocumentId;
    h.registry.openRecovered(recovered(id));
    let releaseDestroy!: () => void;
    let markDestroyStarted!: () => void;
    const destroyStarted = new Promise<void>(resolve => { markDestroyStarted = resolve; });
    h.destroy.mockImplementationOnce(() => new Promise<void>(resolve => {
      releaseDestroy = resolve;
      markDestroyStarted();
    }));

    const pending = h.coordinator.prepare();
    await destroyStarted;
    h.coordinator.resume();
    releaseDestroy();
    expect((await pending).ok).toBe(false);
    expect(h.coordinator.getSnapshot().phase).toBe('idle');
    expect(h.recovery.start).toHaveBeenCalledTimes(1);
  });

  it('allows a new close request after returning while the old destroy is still pending', async () => {
    const h = fixture();
    const id = crypto.randomUUID() as DocumentId;
    h.registry.openRecovered(recovered(id));
    let releaseFirstDestroy!: () => void;
    let markFirstDestroyStarted!: () => void;
    const firstDestroyStarted = new Promise<void>(resolve => { markFirstDestroyStarted = resolve; });
    h.destroy.mockImplementationOnce(() => new Promise<void>(resolve => {
      releaseFirstDestroy = resolve;
      markFirstDestroyStarted();
    }));

    const first = h.coordinator.prepare();
    await firstDestroyStarted;
    h.coordinator.resume();
    const second = h.coordinator.prepare();
    expect(second).not.toBe(first);
    expect((await second).ok).toBe(true);
    releaseFirstDestroy();
    expect((await first).ok).toBe(false);
    expect(h.flushRecovery).toHaveBeenCalledTimes(2);
  });

  it('fails a close request that times out instead of leaving it pending forever', async () => {
    vi.useFakeTimers();
    try {
      const h = fixture();
      const id = crypto.randomUUID() as DocumentId;
      h.registry.openRecovered(recovered(id));
      let markDestroyStarted!: () => void;
      const destroyStarted = new Promise<void>(resolve => { markDestroyStarted = resolve; });
      h.destroy.mockImplementationOnce(() => new Promise<void>(() => { markDestroyStarted(); }));

      const pending = h.coordinator.prepare();
      await destroyStarted;
      await vi.advanceTimersByTimeAsync(5_000);
      const result = await pending;
      expect(result.ok).toBe(false);
      expect(result.ok ? '' : result.error.message).toContain('超时');
      expect(h.coordinator.getSnapshot().phase).toBe('failed');
      h.coordinator.resume();
      expect(h.coordinator.getSnapshot().phase).toBe('idle');
    } finally {
      vi.useRealTimers();
    }
  });

  it('turns a stalled recovery flush into a retryable failure instead of preparing forever', async () => {
    vi.useFakeTimers();
    try {
      const h = fixture();
      const id = crypto.randomUUID() as DocumentId;
      h.registry.openRecovered(recovered(id));
      h.flushRecovery.mockImplementationOnce(() => new Promise(() => {}));

      const pending = h.coordinator.prepare();
      await vi.advanceTimersByTimeAsync(4_000);
      const result = await pending;
      expect(result.ok).toBe(false);
      expect(result.ok ? '' : result.error.message).toContain('恢复副本写入超时');
      expect(h.coordinator.getSnapshot()).toMatchObject({ phase: 'failed', failedDocumentIds: [id] });
      expect(h.registry.getDocument(id)?.summary.hotExitFrozen).toBe(true);
      h.coordinator.resume();
      expect(h.registry.getDocument(id)?.summary.hotExitFrozen).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('turns a stalled session flush into a retryable failure', async () => {
    vi.useFakeTimers();
    try {
      const h = fixture();
      h.registry.openRecovered(recovered(crypto.randomUUID() as DocumentId));
      h.session.flush.mockImplementationOnce(() => new Promise(() => {}));

      const pending = h.coordinator.prepare();
      await vi.advanceTimersByTimeAsync(4_000);
      const result = await pending;
      expect(result.ok).toBe(false);
      expect(result.ok ? '' : result.error.message).toContain('会话清单保存超时');
      expect(h.coordinator.getSnapshot().phase).toBe('failed');
      h.coordinator.resume();
      expect(h.coordinator.getSnapshot().phase).toBe('idle');
    } finally {
      vi.useRealTimers();
    }
  });

  it('turns a stalled window-session removal into a retryable failure', async () => {
    vi.useFakeTimers();
    try {
      const h = fixture();
      h.registry.openRecovered(recovered(crypto.randomUUID() as DocumentId));
      h.removeWindowSession.mockImplementationOnce(() => new Promise(() => {}));

      const pending = h.coordinator.prepare();
      await vi.advanceTimersByTimeAsync(3_000);
      const result = await pending;
      expect(result.ok).toBe(false);
      expect(result.ok ? '' : result.error.message).toContain('窗口会话清理超时');
      expect(h.coordinator.getSnapshot().phase).toBe('failed');
      expect(h.destroy).not.toHaveBeenCalled();
      h.coordinator.resume();
      expect(h.coordinator.getSnapshot().phase).toBe('idle');
    } finally {
      vi.useRealTimers();
    }
  });

  it('bounds prepareForUpdate when the session flush stalls', async () => {
    vi.useFakeTimers();
    try {
      const h = fixture();
      h.registry.openRecovered(recovered(crypto.randomUUID() as DocumentId));
      h.session.flush.mockImplementationOnce(() => new Promise(() => {}));

      const pending = h.coordinator.prepareForUpdate();
      await vi.advanceTimersByTimeAsync(4_000);
      const result = await pending;
      expect(result.ok).toBe(false);
      expect(result.ok ? '' : result.error.message).toContain('会话清单保存超时');
      expect(h.coordinator.getSnapshot().phase).toBe('idle');
      expect(h.registry.getSnapshot().documents.every(document => !document.hotExitFrozen)).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});
