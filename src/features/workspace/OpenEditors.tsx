import { useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import type { DocumentId } from '../../shared/contracts/files';
import type { DocumentSummary } from '../editor/documents';

function uniqueIds(ids: readonly DocumentId[]): DocumentId[] {
  return [...new Set(ids)];
}

export function OpenEditors({ documents, activeId, busy, onSelect, onClose, onCloseMany }: {
  documents: readonly DocumentSummary[];
  activeId: DocumentId | null;
  busy: boolean;
  onSelect: (id: DocumentId) => void;
  onClose: (id: DocumentId) => void;
  onCloseMany: (ids: readonly DocumentId[]) => void;
}) {
  const [selected, setSelected] = useState<readonly DocumentId[]>([]);
  const [anchor, setAnchor] = useState<DocumentId | null>(null);
  const [focusId, setFocusId] = useState<DocumentId | null>(null);
  const list = useRef<HTMLUListElement>(null);
  const liveIds = new Set(documents.map(document => document.id));
  const selectedIds = selected.filter(id => liveIds.has(id));
  const selectedSet = new Set(selectedIds);
  const effectiveAnchor = anchor && liveIds.has(anchor) ? anchor : null;
  const effectiveFocus = focusId && liveIds.has(focusId)
    ? focusId : activeId && liveIds.has(activeId) ? activeId : documents[0]?.id ?? null;

  function focusRow(id: DocumentId) {
    requestAnimationFrame(() => {
      const row = [...(list.current?.querySelectorAll<HTMLButtonElement>('[role="option"]') ?? [])]
        .find(candidate => candidate.dataset.documentId === id);
      row?.focus();
    });
  }

  function selectionRange(targetId: DocumentId): DocumentId[] {
    const targetIndex = documents.findIndex(document => document.id === targetId);
    if (targetIndex < 0) return [];
    const anchorId = effectiveAnchor ?? effectiveFocus ?? targetId;
    const anchorIndex = documents.findIndex(document => document.id === anchorId);
    const start = anchorIndex < 0 ? targetIndex : anchorIndex;
    return documents.slice(Math.min(start, targetIndex), Math.max(start, targetIndex) + 1)
      .map(document => document.id);
  }

  function selectRow(event: MouseEvent<HTMLButtonElement>, id: DocumentId) {
    if (event.shiftKey) {
      const range = selectionRange(id);
      setSelected(event.ctrlKey || event.metaKey ? uniqueIds([...selectedIds, ...range]) : range);
      setAnchor(effectiveAnchor ?? effectiveFocus ?? id);
      setFocusId(id);
      return;
    }
    if (event.ctrlKey || event.metaKey) {
      setSelected(selectedIds.includes(id)
        ? selectedIds.filter(candidate => candidate !== id)
        : [...selectedIds, id]);
      setAnchor(id);
      setFocusId(id);
      return;
    }
    setSelected([id]);
    setAnchor(id);
    setFocusId(id);
    onSelect(id);
  }

  function selectKeyboard(id: DocumentId, extend: boolean, activate: boolean) {
    const range = extend ? selectionRange(id) : [id];
    setSelected(range);
    setFocusId(id);
    if (extend) setAnchor(effectiveAnchor ?? effectiveFocus ?? id);
    else setAnchor(id);
    focusRow(id);
    if (activate) onSelect(id);
  }

  function moveFocus(delta: number, extend: boolean) {
    if (documents.length === 0) return;
    const current = effectiveFocus ?? documents[0]!.id;
    const found = documents.findIndex(document => document.id === current);
    const index = found < 0 ? 0 : found;
    const next = documents[Math.max(0, Math.min(documents.length - 1, index + delta))]!;
    selectKeyboard(next.id, extend, !extend);
  }

  function keyDown(event: KeyboardEvent<HTMLUListElement>) {
    if ((event.target as Element | null)?.closest('.sidebar-row-action')) return;
    if (event.key === 'Delete' || event.key === 'Backspace') {
      const targets = selectedIds.length > 0 ? selectedIds : effectiveFocus ? [effectiveFocus] : [];
      if (targets.length === 0 || busy) return;
      event.preventDefault();
      onCloseMany(targets);
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a') {
      event.preventDefault();
      const ids = documents.map(document => document.id);
      setSelected(ids);
      setAnchor(ids[0] ?? null);
      if (!effectiveFocus && ids[0]) setFocusId(ids[0]);
      return;
    }
    if (event.key === 'Escape') {
      if (selectedIds.length === 0) return;
      event.preventDefault();
      setSelected([]);
      setAnchor(null);
      return;
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      moveFocus(event.key === 'ArrowDown' ? 1 : -1, event.shiftKey);
      return;
    }
    if (event.key === 'Home' || event.key === 'End') {
      if (documents.length === 0) return;
      event.preventDefault();
      selectKeyboard((event.key === 'Home' ? documents[0] : documents.at(-1))!.id, event.shiftKey, false);
      return;
    }
    if (event.key === 'Enter') {
      const target = effectiveFocus ?? documents[0]?.id;
      if (!target) return;
      event.preventDefault();
      onSelect(target);
    }
  }

  if (documents.length === 0) return null;
  return <details className="open-editors">
    <summary>已打开的编辑器 <span>{documents.length}</span></summary>
    <ul ref={list} role="listbox" aria-label="已打开的编辑器" aria-multiselectable="true"
      onKeyDown={keyDown}>
      {documents.map(item => <li key={item.id} role="none" data-active={activeId === item.id}>
        <button type="button" role="option" className="open-editor-select"
          data-document-id={item.id}
          aria-selected={selectedSet.has(item.id)}
          aria-description={item.dirty ? '有未保存修改' : '没有未保存修改'}
          aria-current={activeId === item.id ? 'page' : undefined}
          title={item.displayPath ?? item.title}
          onFocus={() => setFocusId(item.id)}
          onClick={event => selectRow(event, item.id)}>
          <span className="open-editor-mark" aria-hidden="true">{item.dirty ? '●' : '◇'}</span>
          <span>{item.title}</span>
        </button>
        <button type="button" className="sidebar-row-action" disabled={busy || item.closing}
          onClick={event => { event.stopPropagation(); onClose(item.id); }}
          aria-label={`关闭编辑器 ${item.title}`} title="关闭编辑器">×</button>
      </li>)}
    </ul>
  </details>;
}
