import { useEffect, useId, useRef, useState } from 'react';
import type { DirectoryEntry, FileRef, RenamedDocument, TransferMode } from '../../shared/contracts/files';
import type { WorkspaceStore } from './store';
import { transferEntries, type TransferBatchResult, type TransferFailure } from './transfer-batch';

interface PendingTransfer {
  sources: readonly DirectoryEntry[];
  target: FileRef;
  targetName: string;
  mode: TransferMode;
  onComplete?: ((result: TransferBatchResult) => void) | undefined;
}

interface TransferOutcome {
  mode: TransferMode;
  succeeded: number;
  failed: readonly TransferFailure[];
}

interface TransferProgress {
  completed: number;
  total: number;
}

function failureSummary(mode: TransferMode, result: TransferBatchResult) {
  const verb = mode === 'copy' ? '复制' : '移动';
  const details = result.failed.slice(0, 5)
    .map(item => `${item.source.ref.relativePath}：${item.message}`)
    .join('；');
  const more = result.failed.length > 5 ? `；另有 ${result.failed.length - 5} 项` : '';
  return `已${verb} ${result.succeeded.length} 项，${result.failed.length} 项失败：${details}${more}`;
}

export function useFileTransfer(store: WorkspaceStore, onRenamed: ((documents: readonly RenamedDocument[]) => void) | undefined) {
  const [pending, setPending] = useState<PendingTransfer | null>(null);
  const [outcome, setOutcome] = useState<TransferOutcome | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<TransferProgress | null>(null);
  const running = useRef(false);
  const titleId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const origin = useRef<HTMLElement | null>(null);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    const element = dialog.current;
    if (pending) {
      element?.showModal();
      cancelButton.current?.focus();
    }
    return () => element?.close();
  }, [pending]);
  useEffect(() => {
    if (outcome) cancelButton.current?.focus();
  }, [outcome]);

  function close() {
    setPending(null);
    setOutcome(null);
    setError(null);
    setProgress(null);
    requestAnimationFrame(() => { if (origin.current?.isConnected) origin.current.focus(); });
  }

  async function perform(transfer: PendingTransfer) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError(null);
    setOutcome(null);
    setProgress({ completed: 0, total: transfer.sources.length });
    try {
      const result = await transferEntries(
        transfer.sources,
        transfer.target,
        transfer.mode,
        (source, target, mode) => store.transferEntry(source, target, mode),
        update => {
          if (mounted.current) setProgress({ completed: update.completed, total: update.total });
        },
      );
      transfer.onComplete?.(result);
      if (result.renamedDocuments.length > 0) onRenamed?.(result.renamedDocuments);
      if (transfer.mode === 'copy' && result.succeeded.length > 0) {
        const paths = result.succeeded.map(item => item.entry.ref.relativePath);
        const primary = paths.at(-1) ?? null;
        store.setSelection(paths, primary, primary);
      }
      if (result.failed.length === 0) {
        if (mounted.current) close();
      } else if (transfer.mode === 'move') {
        if (mounted.current) {
          setOutcome({ mode: transfer.mode, succeeded: result.succeeded.length, failed: result.failed });
        }
      } else if (mounted.current) {
        setPending(null);
        setError(failureSummary(transfer.mode, result));
      }
    } catch (unexpected) {
      if (mounted.current) {
        setPending(null);
        setError(unexpected instanceof Error ? unexpected.message : '操作失败，请重试。');
      }
    } finally {
      running.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  function request(
    sources: readonly DirectoryEntry[],
    target: FileRef,
    targetName: string,
    mode: TransferMode,
    onComplete?: (result: TransferBatchResult) => void,
  ) {
    if (running.current || pending || sources.length === 0) return;
    origin.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const transfer = { sources: [...sources], target, targetName, mode, onComplete };
    setError(null);
    setOutcome(null);
    setProgress(null);
    if (mode === 'move') setPending(transfer);
    else void perform(transfer);
  }

  const title = outcome
    ? `${outcome.mode === 'move' ? '移动' : '复制'}完成（部分失败）`
    : pending
      ? pending.sources.length === 1
        ? `移动${pending.sources[0]!.kind === 'directory' ? '文件夹' : '文件'}`
        : `移动 ${pending.sources.length} 个项目`
      : '';

  const view = <>
    {!pending && error && <p className="tree-state field-error" role="alert">{error}</p>}
    {pending && <dialog ref={dialog} className="file-operation-dialog" aria-labelledby={titleId}
      onCancel={event => { event.preventDefault(); if (!busy) close(); }}>
      <h2 id={titleId}>{title}</h2>
      {outcome ? <>
        <p>已成功 {outcome.succeeded} 项，失败 {outcome.failed.length} 项。</p>
        <p>已完成的移动不会回滚；失败项仍保留在原位置。</p>
        <ul className="transfer-source-list">
          {outcome.failed.map(item => <li key={`${item.source.ref.grantId}:${item.source.ref.relativePath}`}>
            {item.source.ref.relativePath}：{item.message}
          </li>)}
        </ul>
        <footer>
          <button ref={cancelButton} type="button" className="plain-button" onClick={close}>关闭</button>
        </footer>
      </> : <>
        <dl>
          {pending.sources.length === 1
            ? <><dt>来源</dt><dd>{pending.sources[0]!.ref.relativePath}</dd></>
            : <>
              <dt>项目</dt>
              <dd>
                <ul className="transfer-source-list">
                  {pending.sources.slice(0, 8).map(source => <li key={`${source.ref.grantId}:${source.ref.relativePath}`}>{source.ref.relativePath}</li>)}
                  {pending.sources.length > 8 && <li>以及另外 {pending.sources.length - 8} 项</li>}
                </ul>
              </dd>
            </>}
          <dt>目标文件夹</dt><dd>{pending.targetName}{pending.target.relativePath ? ` / ${pending.target.relativePath}` : ''}</dd>
        </dl>
        <p>{pending.sources.length > 1
          ? '多个项目将逐项移动；失败项会单独列出，已完成的移动不会回滚。目标有同名项目时不会覆盖。'
          : '移动后将更新已打开文档的路径；目标有同名项目时不会覆盖。'}</p>
        {busy && progress && <p role="status">正在移动 {Math.min(progress.completed + 1, progress.total)}/{progress.total}…</p>}
        <footer>
          <button ref={cancelButton} type="button" className="plain-button" disabled={busy} onClick={close}>取消移动</button>
          <button type="button" className="primary-button" disabled={busy} onClick={() => void perform(pending)}>
            {busy ? '正在移动…' : '确认移动'}
          </button>
        </footer>
      </>}
    </dialog>}
  </>;
  return { request, view };
}
