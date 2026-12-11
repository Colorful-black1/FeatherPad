import { exit } from '@tauri-apps/api/app';
import { getAllWindows, getCurrentWindow } from '@tauri-apps/api/window';
import { files } from '../../bridge/files';
import { desktopBridge } from '../../bridge/desktop';
import type {
  DiscardRecoveryRequest, DiscardRecoveryResult, DocumentId, ResultEnvelope,
} from '../../shared/contracts/files';
import { documents, type DocumentRegistry } from '../editor/documents';
import { recoveries, type RecoveryCoordinator } from '../editor/recovery';
import { session, type SessionCoordinator } from './session';

export interface HotExitSnapshot {
  phase: 'idle' | 'preparing' | 'failed';
  error: string | null;
  failedDocumentIds: readonly DocumentId[];
}

type RecoveryActions = Pick<RecoveryCoordinator, 'start' | 'stop' | 'flush'>;
type SessionActions = Pick<SessionCoordinator, 'start' | 'stop' | 'flush' | 'clear'>;
type DiscardRecovery = (request: DiscardRecoveryRequest) => Promise<ResultEnvelope<DiscardRecoveryResult>>;

function failed(message: string, retryable = true): ResultEnvelope<never> {
  return { ok: false, error: { code: 'PARTIAL_FAILURE', message, retryable } };
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

async function destroyWindow() {
  await getCurrentWindow().destroy();
}

async function exitApplication() {
  await exit(0);
}

async function windowCount() {
  return (await getAllWindows()).length;
}

async function focusCurrentWindow() {
  try {
    const window = getCurrentWindow();
    await window.unminimize();
    await window.setFocus();
  } catch {
    // Focus is best effort; the failure dialog remains keyboard reachable.
  }
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), Math.max(0, timeoutMs));
    promise.then(
      value => { clearTimeout(timer); resolve(value); },
      error => { clearTimeout(timer); reject(error); },
    );
  });
}

// A close request has a bounded budget so recovery/IPC stalls cannot leave the
// dialog disabled forever. The grace period covers the final exit/destroy step.
const EXIT_BUDGET_MS = 10_000;
const CLOSE_GRACE_MS = 5_000;
const RECOVERY_STEP_TIMEOUT_MS = 4_000;
const SESSION_STEP_TIMEOUT_MS = 4_000;
const WINDOW_SESSION_TIMEOUT_MS = 3_000;
const DESTROY_TIMEOUT_MS = 5_000;
const EXIT_TIMEOUT_MS = 3_000;
const WINDOW_COUNT_TIMEOUT_MS = 2_000;
const DEADLINE_MESSAGE = '安全退出超过等待上限；应用保持打开，当前正文仍在内存中。';

function cancelled(): ResultEnvelope<{ ready: true }> {
  return {
    ok: false,
    error: { code: 'CANCELLED', message: '退出操作已取消。', retryable: true },
  };
}

export class HotExitCoordinator {
  private snapshot: HotExitSnapshot = { phase: 'idle', error: null, failedDocumentIds: [] };
  private readonly listeners = new Set<() => void>();
  private active: Promise<ResultEnvelope<{ ready: true }>> | null = null;
  private frozen = false;
  private generation = 0;

  constructor(
    private readonly registry: DocumentRegistry,
    private readonly recovery: RecoveryActions,
    private readonly session: SessionActions,
    private readonly discard: DiscardRecovery = files.discardRecovery,
    private readonly destroy: () => Promise<void> = destroyWindow,
    private readonly removeWindowSession = desktopBridge.removeCurrentWindowSession,
    private readonly countWindows: () => Promise<number> = windowCount,
    private readonly exitApp: () => Promise<void> = exitApplication,
  ) {}

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  readonly getSnapshot = () => this.snapshot;

  prepare(): Promise<ResultEnvelope<{ ready: true }>> {
    if (this.active) return this.active;
    const generation = this.generation;
    const operation = this.prepareNow(generation).finally(() => {
      if (this.active === operation) this.active = null;
    });
    this.active = operation;
    return operation;
  }

  /**
   * The installer retries WM_CLOSE after its own wait expires. A retry in the
   * failed state must run the handshake again instead of returning the stale
   * failure forever; preparing requests are coalesced by `prepare()`.
   */
  requestClose(): Promise<ResultEnvelope<{ ready: true }>> {
    if (this.snapshot.phase !== 'idle') void focusCurrentWindow();
    return this.prepare();
  }

  /**
   * Freezes editing and captures the latest recovery/session state without
   * destroying the window. The update installer owns the process exit and
   * restart; the window session must stay in place so the new version can
   * restore the same tabs.
   */
  async prepareForUpdate(): Promise<ResultEnvelope<{ ready: true }>> {
    if (this.active) return failed('另一个退出操作正在进行。', false) as ResultEnvelope<{ ready: true }>;
    this.freeze();
    const deadline = Date.now() + EXIT_BUDGET_MS;
    const { failedIds, errors } = await this.flushDirty(deadline);
    if (failedIds.length > 0) {
      this.resume();
      const message = errors.length > 0
        ? `无法准备更新：${[...new Set(errors)].join('；')}` : '无法准备更新。';
      return failed(message) as ResultEnvelope<{ ready: true }>;
    }
    try {
      const savedSession = await this.step(this.session.flush(), deadline,
        SESSION_STEP_TIMEOUT_MS, '会话清单保存超时。');
      if (!savedSession.ok) {
        this.resume();
        return failed(`无法准备更新：${savedSession.error.message}`) as ResultEnvelope<{ ready: true }>;
      }
    } catch (error) {
      this.resume();
      return failed(`无法准备更新：${errorMessage(error, '会话清单保存超时。')}`) as ResultEnvelope<{ ready: true }>;
    }
    return { ok: true, value: { ready: true } };
  }

  async discardAndExit(): Promise<ResultEnvelope<{ ready: true }>> {
    if (this.active) return this.active;
    const generation = this.generation;
    const operation = this.discardAndExitNow(generation).finally(() => {
      if (this.active === operation) this.active = null;
    });
    this.active = operation;
    return operation;
  }

  resume() {
    // Invalidate any exit operation that is still waiting on an IPC call. Its
    // late continuation must not publish a new failure or destroy the window
    // after the user has returned to the editor.
    this.generation += 1;
    this.active = null;
    const wasFrozen = this.frozen;
    this.frozen = false;
    if (wasFrozen) {
      this.registry.cancelHotExit();
      this.recovery.start();
      this.session.start();
    }
    if (this.snapshot.phase !== 'idle') {
      this.publish({ phase: 'idle', error: null, failedDocumentIds: [] });
    }
  }

  private async flushDirty(deadline: number): Promise<{ failedIds: DocumentId[]; errors: string[] }> {
    const failedIds: DocumentId[] = [];
    const errors: string[] = [];
    for (const id of this.dirtyIds()) {
      if (Date.now() >= deadline) {
        failedIds.push(id);
        errors.push(DEADLINE_MESSAGE);
        continue;
      }
      let result: ResultEnvelope<{ durableVersion: number } | null>;
      try {
        result = await this.step(this.recovery.flush(id, 'hot-exit'), deadline,
          RECOVERY_STEP_TIMEOUT_MS, '恢复副本写入超时。');
      } catch (error) {
        failedIds.push(id);
        errors.push(errorMessage(error, '恢复副本写入超时。'));
        continue;
      }
      if (!result.ok) {
        failedIds.push(id);
        errors.push(result.error.message);
      } else if (this.registry.getDocument(id)?.summary.dirty
        && !this.registry.getDocument(id)?.summary.recoveryProtected) {
        failedIds.push(id);
        errors.push('最新未保存版本尚无已核对的恢复副本。');
      }
    }
    return { failedIds, errors };
  }

  private async prepareNow(generation: number): Promise<ResultEnvelope<{ ready: true }>> {
    this.freeze();
    this.publish({ phase: 'preparing', error: null, failedDocumentIds: [] });
    const deadline = Date.now() + EXIT_BUDGET_MS;
    const { failedIds, errors } = await this.flushDirty(deadline);
    if (this.isCancelled(generation)) return cancelled();
    if (failedIds.length > 0) return this.fail(failedIds, errors);
    let savedSession: ResultEnvelope<{ saved: true; persistedAt: string }>;
    try {
      savedSession = await this.step(this.session.flush(), deadline,
        SESSION_STEP_TIMEOUT_MS, '会话清单保存超时。');
    } catch (error) {
      if (this.isCancelled(generation)) return cancelled();
      return this.fail([], [errorMessage(error, '会话清单保存超时。')]);
    }
    if (this.isCancelled(generation)) return cancelled();
    if (!savedSession.ok) return this.fail([], [savedSession.error.message]);
    let removed: ResultEnvelope<{ removed: boolean }>;
    try {
      removed = await this.step(this.removeWindowSession(), deadline,
        WINDOW_SESSION_TIMEOUT_MS, '窗口会话清理超时。');
    } catch (error) {
      if (this.isCancelled(generation)) return cancelled();
      return this.fail([], [errorMessage(error, '窗口会话清理超时。')]);
    }
    if (this.isCancelled(generation)) return cancelled();
    if (!removed.ok) return this.fail([], [removed.error.message]);
    try {
      await this.closeWindow(deadline + CLOSE_GRACE_MS, () => this.isCancelled(generation));
      if (this.isCancelled(generation)) return cancelled();
      this.publish({ phase: 'idle', error: null, failedDocumentIds: [] });
      return { ok: true, value: { ready: true } };
    } catch (error) {
      if (this.isCancelled(generation)) return cancelled();
      return this.fail([], [errorMessage(error, '窗口关闭请求未确认；本地恢复快照和会话清单已保存。')]);
    }
  }

  private async discardAndExitNow(generation: number): Promise<ResultEnvelope<{ ready: true }>> {
    this.freeze();
    this.publish({ phase: 'preparing', error: null, failedDocumentIds: [] });
    this.recovery.stop();
    this.session.stop();
    const deadline = Date.now() + EXIT_BUDGET_MS;
    const dirty = this.dirtyIds();
    const failedIds: DocumentId[] = [];
    const errors: string[] = [];
    for (const id of dirty) {
      const document = this.registry.getDocument(id);
      if (!document) continue;
      const throughVersion = document.summary.version;
      if (!Number.isSafeInteger(throughVersion) || throughVersion >= Number.MAX_SAFE_INTEGER) {
        failedIds.push(id);
        errors.push('文档版本无法安全推进，请先另存当前内容。');
        continue;
      }
      if (Date.now() >= deadline) {
        failedIds.push(id);
        errors.push(DEADLINE_MESSAGE);
        continue;
      }
      let result: ResultEnvelope<DiscardRecoveryResult>;
      try {
        result = await this.step(this.discard({ documentId: id, throughVersion }), deadline,
          RECOVERY_STEP_TIMEOUT_MS, '放弃标记写入超时。');
      } catch {
        result = { ok: false, error: { code: 'IPC_UNAVAILABLE',
          message: '放弃标记的结果未确认，当前正文仍保留。', retryable: false } };
      } finally {
        // The tombstone may already be durable even when its acknowledgement is lost.
        // Advance the generation while retaining the hot-exit input fence and undo.
        this.registry.cancelClose(id, throughVersion);
      }
      if (this.isCancelled(generation)) return cancelled();
      if (!result.ok || result.value.documentId !== id
        || result.value.throughVersion !== throughVersion
        || result.value.discarded !== true) {
        failedIds.push(id);
        errors.push(result.ok ? '放弃回执与当前文档版本不匹配。' : result.error.message);
      }
    }
    if (failedIds.length > 0) return this.fail(failedIds, errors);
    let cleared: ResultEnvelope<{ cleared: true }>;
    try {
      cleared = await this.step(this.session.clear(), deadline,
        SESSION_STEP_TIMEOUT_MS, '会话清单清理超时。');
    } catch (error) {
      if (this.isCancelled(generation)) return cancelled();
      return this.fail([], [errorMessage(error, '会话清单清理超时。')]);
    }
    if (this.isCancelled(generation)) return cancelled();
    if (!cleared.ok) return this.fail([], [cleared.error.message]);
    try {
      await this.closeWindow(deadline + CLOSE_GRACE_MS, () => this.isCancelled(generation));
      if (this.isCancelled(generation)) return cancelled();
      this.publish({ phase: 'idle', error: null, failedDocumentIds: [] });
      return { ok: true, value: { ready: true } };
    } catch (error) {
      if (this.isCancelled(generation)) return cancelled();
      return this.fail([], [errorMessage(error, '放弃标记与会话清理已完成，但窗口关闭请求未确认。')]);
    }
  }

  private freeze() {
    if (this.frozen) return;
    this.frozen = true;
    this.session.stop();
    this.recovery.stop();
    this.registry.beginHotExit();
  }

  private isCancelled(generation: number) {
    return generation !== this.generation;
  }

  private step<T>(promise: Promise<T>, deadline: number, maxMs: number, message: string): Promise<T> {
    const remaining = deadline - Date.now();
    if (remaining <= 0) return Promise.reject(new Error(DEADLINE_MESSAGE));
    return withTimeout(promise, Math.min(maxMs, remaining), message);
  }

  /**
   * Destroying the window keeps the normal Destroyed cleanup (including CLI
   * wait completion). If that acknowledgement stalls for the last window, the
   * process can end directly because recovery and session state are confirmed;
   * with other windows present only the current window may be destroyed.
   */
  private async closeWindow(deadline: number, cancelled: () => boolean): Promise<void> {
    const single = await this.isSingleWindow(deadline);
    if (cancelled()) return;
    try {
      await this.step(this.destroy(), deadline, DESTROY_TIMEOUT_MS,
        '窗口关闭请求超时未确认；本地恢复快照和会话清单已保存。');
    } catch (error) {
      if (cancelled()) throw error;
      // Other windows may have finished closing while this destroy was
      // waiting, leaving this request as the last-window owner.
      if (!single && !(await this.isSingleWindow(deadline))) throw error;
      if (cancelled()) throw error;
      await this.step(this.exitApp(), deadline, EXIT_TIMEOUT_MS,
        '应用退出请求超时未确认；恢复快照和会话清单已保存。');
    }
  }

  private async isSingleWindow(deadline: number): Promise<boolean> {
    try {
      const count = await this.step(this.countWindows(), deadline,
        WINDOW_COUNT_TIMEOUT_MS, '窗口数量确认超时。');
      return count === 1;
    } catch {
      return false;
    }
  }

  private dirtyIds() {
    return this.registry.getSnapshot().documents
      .filter(document => document.dirty)
      .map(document => document.id);
  }

  private fail(documentIds: readonly DocumentId[], errors: readonly string[]) {
    const unique = [...new Set(errors.filter(Boolean))];
    const message = unique.length > 0
      ? `无法安全退出：${unique.join('；')}`
      : '无法安全退出：恢复状态尚未确认。';
    this.publish({ phase: 'failed', error: message, failedDocumentIds: documentIds });
    return failed(message) as ResultEnvelope<{ ready: true }>;
  }

  private publish(snapshot: HotExitSnapshot) {
    this.snapshot = snapshot;
    this.listeners.forEach(listener => listener());
  }
}

export const hotExit = new HotExitCoordinator(documents, recoveries, session);
