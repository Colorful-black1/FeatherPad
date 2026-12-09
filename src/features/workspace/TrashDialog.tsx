import { useEffect, useRef, useState } from 'react';
import { files } from '../../bridge/files';
import type {
  DirectoryEntry, DocumentId, ResultEnvelope, SaveRequest, TrashDocument, TrashEntryRequest,
  TrashEntryResult, TrashImpact,
} from '../../shared/contracts/files';
import type { WorkspaceStore } from './store';

interface TrashDialogProps {
  entries: readonly DirectoryEntry[];
  store: WorkspaceStore;
  documents: readonly { id: DocumentId; title: string; dirty: boolean }[];
  captureSnapshots: (ids: readonly DocumentId[]) => ResultEnvelope<SaveRequest[]>;
  saveDocuments: (ids: readonly DocumentId[]) => Promise<string | null>;
  onTrashed: (results: readonly TrashEntryResult[], failedCount: number) => void;
  onClose: () => void;
}

interface TrashImpactEntry {
  entry: DirectoryEntry;
  impact: TrashImpact;
}

interface TrashLoadFailure {
  entry: DirectoryEntry;
  message: string;
}

interface TrashRequestEntry {
  entry: DirectoryEntry;
  request: TrashEntryRequest;
}

interface TrashFailure {
  entry: DirectoryEntry;
  message: string;
}

export function TrashDialog({ entries, ...props }: TrashDialogProps) {
  if (entries.length === 1) return <SingleTrashDialog entry={entries[0]!} {...props} />;
  return <BatchTrashDialog entries={entries} {...props} />;
}

function SingleTrashDialog({ entry, store, documents, captureSnapshots, saveDocuments, onTrashed, onClose }: Omit<TrashDialogProps, 'entries'> & {
  entry: DirectoryEntry;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const pending = useRef<TrashEntryRequest | null>(null);
  const [impact, setImpact] = useState<TrashImpact | null>(null);
  const [phase, setPhase] = useState<'loading' | 'ready' | 'saving' | 'trashing' | 'uncertain'>('loading');
  const [error, setError] = useState<string | null>(null);
  const busy = phase === 'loading' || phase === 'saving' || phase === 'trashing';
  const cannotCancel = phase === 'saving' || phase === 'trashing' || phase === 'uncertain';
  const dirty = impact?.affectedDocuments.filter(affected => documents.some(document => document.id === affected.documentId && document.dirty)) ?? [];

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    element.showModal();
    cancel.current?.focus();
    let active = true;
    void store.reloadEntry(entry.ref).then(async current => {
      if (!active) return;
      if (!current) { setError('项目已不在当前文件夹中，或目录读取失败。'); setPhase('ready'); return; }
      const result = await files.trashImpact({ ref: current.ref, expectedRevision: current.revision });
      if (!active) return;
      if (result.ok) setImpact(result.value);
      else setError(result.error.message);
      setPhase('ready');
    });
    return () => { active = false; element.close(); };
  }, [entry, store]);

  async function refreshImpact() {
    setPhase('loading');
    setError(null);
    const current = await store.reloadEntry(entry.ref);
    if (!current) {
      setImpact(null);
      setError('项目已不在当前文件夹中，或目录读取失败。请关闭后刷新目录。');
    } else {
      const result = await files.trashImpact({ ref: current.ref, expectedRevision: current.revision });
      if (result.ok) setImpact(result.value);
      else { setImpact(null); setError(result.error.message); }
    }
    setPhase('ready');
  }

  async function saveFirst() {
    if (!impact || phase !== 'ready') return;
    setPhase('saving');
    setError(null);
    const failure = await saveDocuments(impact.affectedDocuments.map(document => document.documentId));
    if (failure) { setError(failure); setPhase('ready'); return; }
    await refreshImpact();
  }

  async function submit() {
    if (phase !== 'ready' && phase !== 'uncertain') return;
    if (!pending.current) {
      if (!impact || error) return;
      const snapshots = captureSnapshots(impact.affectedDocuments.filter(document => document.canSnapshot).map(document => document.documentId));
      if (!snapshots.ok) { setError(snapshots.error.message); return; }
      pending.current = { ref: impact.ref, expectedRevision: impact.revision, expectedIdentity: impact.identity,
        requestId: crypto.randomUUID(), affectedDocumentIds: impact.affectedDocuments.map(document => document.documentId), snapshots: snapshots.value };
    }
    setPhase('trashing');
    setError(null);
    const result = await store.trashEntry(pending.current);
    if (result.ok) {
      pending.current = null;
      onTrashed([result.value], 0);
      onClose();
      return;
    }
    setError(result.error.message);
    if (result.error.code === 'IPC_UNAVAILABLE') setPhase('uncertain');
    else { pending.current = null; setPhase('ready'); }
  }

  return <dialog ref={dialog} className="trash-dialog" aria-labelledby="trash-title" aria-describedby="trash-description"
    onCancel={event => { event.preventDefault(); if (!cannotCancel) onClose(); }}>
    <header><h2 id="trash-title">移至回收站</h2></header>
    <div className="trash-body" aria-busy={busy}>
      <p id="trash-description">将 1 个{entry.kind === 'directory' ? '文件夹及其中全部内容' : '文件'}移至系统回收站。</p>
      <p className="trash-path">{impact?.displayPath ?? entry.ref.relativePath}</p>
      {phase === 'loading' && <p aria-live="polite">正在核对项目和已打开文档…</p>}
      {impact && <>
        <p>影响 {impact.affectedDocuments.length} 个已打开文档，{dirty.length} 个有未保存修改。</p>
        {impact.affectedDocuments.length > 0 && <ul className="trash-documents">
          {impact.affectedDocuments.map(affected => <li key={affected.documentId}>
            <span>{affected.displayPath}</span>
            <strong>{documents.some(document => document.id === affected.documentId && document.dirty) ? '未保存修改' : affected.canSnapshot ? '已打开' : '只读预览'}</strong>
          </li>)}
        </ul>}
        <p className="trash-hint">已打开的完整缓冲会先保护为本地草稿；回收后仍保留当前内容，可另存为新文件。回收站不可用时停止操作。</p>
      </>}
      {phase === 'saving' && <p aria-live="polite">正在保存修改，尚未回收项目…</p>}
      {phase === 'trashing' && <p aria-live="polite">正在保护草稿并移至回收站…</p>}
      {error && <p className="trash-error" role="alert">{error}</p>}
      {phase === 'uncertain' && <p>上次操作的结果尚未确认。核对会复用原请求，不能取消已经发生的回收。</p>}
    </div>
    <footer>
      <button ref={cancel} className="plain-button" disabled={cannotCancel} onClick={onClose}>取消</button>
      {phase === 'ready' && error && <button className="plain-button" onClick={() => void refreshImpact()}>重新读取影响</button>}
      {dirty.length > 0 && <button className="plain-button" disabled={phase !== 'ready' || !!error}
        onClick={() => void saveFirst()}>保存修改并重新确认</button>}
      <button className="plain-button trash-primary" disabled={(phase !== 'ready' && phase !== 'uncertain') || (phase === 'ready' && (!impact || !!error))}
        onClick={() => void submit()}>{phase === 'uncertain' ? '核对上次结果' : dirty.length > 0 ? '保留草稿并移至回收站' : '移至回收站'}</button>
    </footer>
  </dialog>;
}

function affectedDocuments(impacts: readonly TrashImpactEntry[]): TrashDocument[] {
  const byId = new Map<DocumentId, TrashDocument>();
  for (const { impact } of impacts) {
    for (const document of impact.affectedDocuments) byId.set(document.documentId, document);
  }
  return [...byId.values()];
}

function buildRequests(
  impacts: readonly TrashImpactEntry[],
  snapshots: readonly SaveRequest[],
): TrashRequestEntry[] {
  const byDocument = new Map(snapshots.map(snapshot => [snapshot.documentId, snapshot]));
  return impacts.map(({ entry, impact }) => {
    const documentIds = impact.affectedDocuments.map(document => document.documentId);
    return {
      entry,
      request: {
        ref: impact.ref,
        expectedRevision: impact.revision,
        expectedIdentity: impact.identity,
        requestId: crypto.randomUUID(),
        affectedDocumentIds: documentIds,
        snapshots: impact.affectedDocuments
          .filter(document => document.canSnapshot)
          .map(document => byDocument.get(document.documentId))
          .filter((snapshot): snapshot is SaveRequest => snapshot !== undefined),
      },
    };
  });
}

function BatchTrashDialog({ entries, store, documents, captureSnapshots, saveDocuments, onTrashed, onClose }: TrashDialogProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const queue = useRef<TrashRequestEntry[]>([]);
  const index = useRef(0);
  const successes = useRef<TrashEntryResult[]>([]);
  const failures = useRef<TrashFailure[]>([]);
  const uncertain = useRef<TrashRequestEntry | null>(null);
  const reported = useRef(false);
  const [impacts, setImpacts] = useState<TrashImpactEntry[]>([]);
  const [loadFailures, setLoadFailures] = useState<TrashLoadFailure[]>([]);
  const [phase, setPhase] = useState<'loading' | 'ready' | 'saving' | 'trashing' | 'uncertain' | 'done'>('loading');
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<{ completed: number; total: number } | null>(null);
  const [outcome, setOutcome] = useState<{ succeeded: number; failures: readonly TrashFailure[] } | null>(null);
  const busy = phase === 'loading' || phase === 'saving' || phase === 'trashing';
  const cannotCancel = phase === 'saving' || phase === 'trashing' || phase === 'uncertain';
  const affected = affectedDocuments(impacts);
  const dirty = affected.filter(document => documents.some(candidate => candidate.id === document.documentId && candidate.dirty));

  async function loadImpacts() {
    setPhase('loading');
    setError(null);
    const next: TrashImpactEntry[] = [];
    const failed: TrashLoadFailure[] = [];
    for (const entry of entries) {
      const current = await store.reloadEntry(entry.ref);
      if (!current) {
        failed.push({ entry, message: '项目已不在当前文件夹中，或目录读取失败。' });
        continue;
      }
      const result = await files.trashImpact({ ref: current.ref, expectedRevision: current.revision });
      if (result.ok) next.push({ entry: current, impact: result.value });
      else failed.push({ entry: current, message: result.error.message });
    }
    setImpacts(next);
    setLoadFailures(failed);
    if (next.length === 0) setError(failed[0]?.message ?? '没有可回收的项目。');
    setPhase('ready');
  }

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    element.showModal();
    cancel.current?.focus();
    void loadImpacts();
    return () => element.close();
    // Entries are frozen for the lifetime of this dialog.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function saveFirst() {
    if (phase !== 'ready' || dirty.length === 0) return;
    setPhase('saving');
    setError(null);
    const failure = await saveDocuments(dirty.map(document => document.documentId));
    if (failure) { setError(failure); setPhase('ready'); return; }
    queue.current = [];
    index.current = 0;
    successes.current = [];
    failures.current = [];
    uncertain.current = null;
    reported.current = false;
    setOutcome(null);
    await loadImpacts();
  }

  function finish() {
    setProgress(null);
    if (failures.current.length === 0) {
      if (successes.current.length > 0 && !reported.current) {
        reported.current = true;
        onTrashed(successes.current, 0);
      }
      onClose();
      return;
    }
    if (successes.current.length > 0 && !reported.current) {
      reported.current = true;
      onTrashed(successes.current, failures.current.length);
    }
    setOutcome({ succeeded: successes.current.length, failures: [...failures.current] });
    setPhase('done');
  }

  async function runQueue() {
    setPhase('trashing');
    setError(null);
    for (let cursor = index.current; cursor < queue.current.length; cursor += 1) {
      index.current = cursor;
      const item = queue.current[cursor]!;
      setProgress({ completed: cursor, total: queue.current.length });
      const result = await store.trashEntry(item.request);
      if (result.ok) {
        successes.current.push(result.value);
        index.current = cursor + 1;
        continue;
      }
      if (result.error.code === 'IPC_UNAVAILABLE') {
        uncertain.current = item;
        setPhase('uncertain');
        return;
      }
      failures.current.push({ entry: item.entry, message: result.error.message });
      index.current = cursor + 1;
    }
    setProgress({ completed: queue.current.length, total: queue.current.length });
    finish();
  }

  async function submit() {
    if (phase !== 'ready' || impacts.length === 0 || error) return;
    if (queue.current.length === 0) {
      const snapshots = captureSnapshots(affected.filter(document => document.canSnapshot).map(document => document.documentId));
      if (!snapshots.ok) { setError(snapshots.error.message); return; }
      queue.current = buildRequests(impacts, snapshots.value);
      index.current = 0;
      successes.current = [];
      failures.current = [];
      uncertain.current = null;
      reported.current = false;
    }
    await runQueue();
  }

  async function retryUncertain() {
    const item = uncertain.current;
    if (!item) return;
    setPhase('trashing');
    setError(null);
    const result = await store.trashEntry(item.request);
    if (result.ok) {
      successes.current.push(result.value);
      uncertain.current = null;
      index.current += 1;
      await runQueue();
      return;
    }
    if (result.error.code === 'IPC_UNAVAILABLE') {
      setPhase('uncertain');
      return;
    }
    failures.current.push({ entry: item.entry, message: result.error.message });
    uncertain.current = null;
    index.current += 1;
    await runQueue();
  }

  return <dialog ref={dialog} className="trash-dialog" aria-labelledby="trash-title" aria-describedby="trash-description"
    onCancel={event => { event.preventDefault(); if (!cannotCancel) onClose(); }}>
    <header><h2 id="trash-title">移至回收站</h2></header>
    <div className="trash-body" aria-busy={busy}>
      <p id="trash-description">将 {entries.length} 个项目移至系统回收站。</p>
      <ul className="trash-documents trash-paths">
        {entries.slice(0, 20).map(entry => <li key={`${entry.ref.grantId}:${entry.ref.relativePath}`}>
          <span>{entry.ref.relativePath}</span>
          <strong>{entry.kind === 'directory' ? '文件夹及全部内容' : '文件'}</strong>
        </li>)}
        {entries.length > 20 && <li><span>以及另外 {entries.length - 20} 项</span></li>}
      </ul>
      {phase === 'loading' && <p aria-live="polite">正在核对项目和已打开文档…</p>}
      {impacts.length > 0 && <p>影响 {affected.length} 个已打开文档，{dirty.length} 个有未保存修改。</p>}
      {affected.length > 0 && <ul className="trash-documents">
        {affected.map(document => <li key={document.documentId}>
          <span>{document.displayPath}</span>
          <strong>{documents.some(candidate => candidate.id === document.documentId && candidate.dirty) ? '未保存修改' : document.canSnapshot ? '已打开' : '只读预览'}</strong>
        </li>)}
      </ul>}
      {loadFailures.length > 0 && <div className="trash-error" role="alert">
        <p>以下项目已跳过：</p>
        <ul>{loadFailures.map(failure => <li key={`${failure.entry.ref.grantId}:${failure.entry.ref.relativePath}`}>
          {failure.entry.ref.relativePath}：{failure.message}
        </li>)}</ul>
      </div>}
      {phase === 'saving' && <p aria-live="polite">正在保存修改，尚未回收项目…</p>}
      {phase === 'trashing' && progress && <p aria-live="polite">正在回收 {Math.min(progress.completed + 1, progress.total)}/{progress.total}…</p>}
      {error && <p className="trash-error" role="alert">{error}</p>}
      {phase === 'uncertain' && <p>有一项的结果尚未确认。核对会复用原请求，不能取消已经发生的回收。</p>}
      {outcome && <>
        <p>已成功 {outcome.succeeded} 项，失败 {outcome.failures.length} 项。</p>
        <p>已完成的回收不会回滚；失败项仍保留在原位置。</p>
        <ul className="trash-documents">{outcome.failures.map(failure => <li key={`${failure.entry.ref.grantId}:${failure.entry.ref.relativePath}`}>
          <span>{failure.entry.ref.relativePath}</span><strong>{failure.message}</strong>
        </li>)}</ul>
      </>}
      {phase !== 'done' && <p className="trash-hint">已打开的完整缓冲会先保护为本地草稿；回收后仍保留当前内容，可另存为新文件。批量回收逐项执行，不是原子操作。</p>}
    </div>
    <footer>
      <button ref={cancel} className="plain-button" disabled={cannotCancel} onClick={onClose}>
        {phase === 'done' ? '关闭' : '取消'}
      </button>
      {phase === 'ready' && (error || loadFailures.length > 0) && <button className="plain-button" onClick={() => void loadImpacts()}>重新读取影响</button>}
      {phase === 'ready' && dirty.length > 0 && <button className="plain-button" onClick={() => void saveFirst()}>保存修改并重新确认</button>}
      {phase === 'ready' && <button className="plain-button trash-primary" disabled={impacts.length === 0 || !!error}
        onClick={() => void submit()}>{dirty.length > 0 ? '保留草稿并移至回收站' : '移至回收站'}</button>}
      {phase === 'uncertain' && <button className="plain-button trash-primary" onClick={() => void retryUncertain()}>核对上次结果</button>}
    </footer>
  </dialog>;
}
