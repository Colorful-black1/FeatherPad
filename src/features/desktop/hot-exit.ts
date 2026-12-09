import { getCurrentWindow } from '@tauri-apps/api/window';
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

async function destroyWindow() {
  await getCurrentWindow().destroy();
}

const DESTROY_TIMEOUT_MS = 5_000;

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
   * Native WM_CLOSE can arrive repeatedly while the user is deciding what to
   * do with a failed hot exit. Do not restart or replace that operation; the
   * dialog is already the single owner of the next action.
   */
  requestClose(): Promise<ResultEnvelope<{ ready: true }>> {
    if (this.snapshot.phase === 'failed') {
      return Promise.resolve(failed('请先处理当前的安全退出提示。') as ResultEnvelope<{ ready: true }>);
    }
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
    const { failedIds, errors } = await this.flushDirty();
    if (failedIds.length > 0) {
      this.resume();
      const message = errors.length > 0
        ? `无法准备更新：${[...new Set(errors)].join('；')}` : '无法准备更新。';
      return failed(message) as ResultEnvelope<{ ready: true }>;
    }
    const savedSession = await this.session.flush();
    if (!savedSession.ok) {
      this.resume();
      return failed(`无法准备更新：${savedSession.error.message}`) as ResultEnvelope<{ ready: true }>;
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
    if (!this.frozen) return;
    this.frozen = false;
    this.registry.cancelHotExit();
    this.recovery.start();
    this.session.start();
    this.publish({ phase: 'idle', error: null, failedDocumentIds: [] });
  }

  private async flushDirty(): Promise<{ failedIds: DocumentId[]; errors: string[] }> {
    const failedIds: DocumentId[] = [];
    const errors: string[] = [];
    for (const id of this.dirtyIds()) {
      const result = await this.recovery.flush(id, 'hot-exit');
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
    const { failedIds, errors } = await this.flushDirty();
    if (this.isCancelled(generation)) return cancelled();
    if (failedIds.length > 0) return this.fail(failedIds, errors);
    const savedSession = await this.session.flush();
    if (this.isCancelled(generation)) return cancelled();
    if (!savedSession.ok) return this.fail([], [savedSession.error.message]);
    const removed = await this.removeWindowSession();
    if (this.isCancelled(generation)) return cancelled();
    if (!removed.ok) return this.fail([], [removed.error.message]);
    try {
      await this.destroyWindow();
      if (this.isCancelled(generation)) return cancelled();
      this.publish({ phase: 'idle', error: null, failedDocumentIds: [] });
      return { ok: true, value: { ready: true } };
    } catch (error) {
      if (this.isCancelled(generation)) return cancelled();
      return this.fail([], [error instanceof Error && error.message
        ? error.message : '窗口关闭请求未确认；本地恢复快照和会话清单已保存。']);
    }
  }

  private async discardAndExitNow(generation: number): Promise<ResultEnvelope<{ ready: true }>> {
    this.freeze();
    this.publish({ phase: 'preparing', error: null, failedDocumentIds: [] });
    this.recovery.stop();
    this.session.stop();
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
      let result: ResultEnvelope<DiscardRecoveryResult>;
      try {
        result = await this.discard({ documentId: id, throughVersion });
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
    const cleared = await this.session.clear();
    if (this.isCancelled(generation)) return cancelled();
    if (!cleared.ok) return this.fail([], [cleared.error.message]);
    try {
      await this.destroyWindow();
      if (this.isCancelled(generation)) return cancelled();
      this.publish({ phase: 'idle', error: null, failedDocumentIds: [] });
      return { ok: true, value: { ready: true } };
    } catch (error) {
      if (this.isCancelled(generation)) return cancelled();
      return this.fail([], [error instanceof Error && error.message
        ? error.message : '放弃标记与会话清理已完成，但窗口关闭请求未确认。']);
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

  private async destroyWindow() {
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      await Promise.race([
        this.destroy(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            reject(new Error('窗口关闭请求超时未确认；本地恢复快照和会话清单已保存。'));
          }, DESTROY_TIMEOUT_MS);
        }),
      ]);
    } finally {
      if (timer !== null) clearTimeout(timer);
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
