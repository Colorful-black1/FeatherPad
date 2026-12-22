import { useEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import type { DirectoryEntry, FileRef, RenamedDocument, TransferMode } from '../../shared/contracts/files';
import { EntryInput } from './EntryInput';
import { creationParent, findDirectoryEntry } from './file-actions';
import { workspace, type WorkspaceSnapshot, type WorkspaceStore } from './store';
import { FilterRules } from './FilterRules';
import { acceptedTransferEntries, beginWorkspacePointerDrag, canTransferEntries, consumeWorkspaceDragClick } from './drag-drop';
import { useFileTransfer } from './use-file-transfer';
import {
  dragSourcesFor, isOperationEntry, normalizeSelectedEntries, selectionRange,
  selectedVisibleEntries, visibleEntries,
} from './selection';
import { ExplorerContextMenu, type ExplorerMenuTarget } from './ExplorerContextMenu';
import { EntryIcon } from './FileIcon';

type RequestTransfer = (sources: readonly DirectoryEntry[], target: FileRef, targetName: string, mode: TransferMode) => void;

interface FileClipboard {
  mode: 'copy' | 'cut';
  entries: readonly DirectoryEntry[];
}

interface ExplorerProps {
  currentReference: FileRef | undefined;
  autoLocate?: boolean;
  onOpen: (reference: FileRef, intent?: 'preview' | 'pinned') => void;
  onOpenInNewWindow?: ((entry: DirectoryEntry) => void) | undefined;
  onCompare?: ((entry: DirectoryEntry) => void) | undefined;
  onRenamed?: ((documents: readonly RenamedDocument[]) => void) | undefined;
  onTrash?: ((entries: readonly DirectoryEntry[]) => void) | undefined;
  onOpenMany?: ((entries: readonly DirectoryEntry[]) => void) | undefined;
  onCompareMany?: ((entries: readonly DirectoryEntry[]) => void) | undefined;
  onCopyPaths?: ((entries: readonly DirectoryEntry[], relative: boolean) => void) | undefined;
  onFavorite?: ((entries: readonly DirectoryEntry[]) => void) | undefined;
  onNotice?: ((message: string) => void) | undefined;
  onReveal?: ((entry: DirectoryEntry) => void) | undefined;
  mutationBlocked?: boolean;
  onNewText?: () => void;
  onChooseFile?: () => void;
  onChooseFolder?: () => void;
  onManageWorkspace?: () => void;
  gitStatus?: ReadonlyMap<string, string> | undefined;
  openEditors?: ReactNode;
  store?: WorkspaceStore;
}

interface EditingEntry {
  mode: 'create-file' | 'create-directory' | 'rename';
  parent: FileRef;
  entry?: DirectoryEntry;
}

interface DirectoryContentsProps {
  reference: FileRef;
  depth: number;
  parentKey: string | null;
  snapshot: WorkspaceSnapshot;
  currentReference: FileRef | undefined;
  onOpen: (reference: FileRef, intent?: 'preview' | 'pinned') => void;
  requestTransfer: RequestTransfer;
  onRenamed?: ((documents: readonly RenamedDocument[]) => void) | undefined;
  editing: EditingEntry | null;
  beginEditing: (editing: EditingEntry) => void;
  finishEditing: (focusPath?: string) => void;
  store: WorkspaceStore;
  cutPaths: ReadonlySet<string> | null;
  gitStatus?: ReadonlyMap<string, string> | undefined;
}

const gitColorDescriptions: Record<string, string> = {
  ignored: '已忽略', unstaged: '未暂存修改', staged: '已暂存，未提交',
  untracked: '未跟踪的新文件', conflict: '存在冲突',
};

function gitColorForPath(
  colors: ReadonlyMap<string, string> | undefined,
  grantId: string,
  path: string,
): string | null {
  if (!colors) return null;
  const direct = colors.get(`${grantId}\0${path}`);
  if (direct) return direct;
  let index = path.lastIndexOf('/');
  while (index > 0) {
    const ancestor = path.slice(0, index);
    if (colors.get(`${grantId}\0${ancestor}`) === 'ignored') return 'ignored';
    index = path.lastIndexOf('/', index - 1);
  }
  return null;
}

function EntryRow({
  entry, depth, parentKey, snapshot, currentReference, onOpen, requestTransfer, editing, beginEditing,
  finishEditing, onRenamed, store, cutPaths, gitStatus,
}: {
  entry: DirectoryEntry;
  depth: number;
  parentKey: string | null;
  snapshot: WorkspaceSnapshot;
  currentReference: FileRef | undefined;
  onOpen: (reference: FileRef, intent?: 'preview' | 'pinned') => void;
  requestTransfer: RequestTransfer;
  editing: EditingEntry | null;
  beginEditing: (editing: EditingEntry) => void;
  finishEditing: (focusPath?: string) => void;
  onRenamed?: ((documents: readonly RenamedDocument[]) => void) | undefined;
  store: WorkspaceStore;
  cutPaths: ReadonlySet<string> | null;
  gitStatus?: ReadonlyMap<string, string> | undefined;
}) {
  const expandable = entry.kind === 'directory';
  const expanded = expandable && snapshot.expanded[entry.ref.relativePath] === true;
  const current = currentReference?.grantId === entry.ref.grantId
    && currentReference.relativePath === entry.ref.relativePath;
  const selected = snapshot.selectedPaths.includes(entry.ref.relativePath);
  const cut = cutPaths?.has(`${entry.ref.grantId}\0${entry.ref.relativePath}`) === true;
  const gitColor = gitColorForPath(gitStatus, entry.ref.grantId, entry.ref.relativePath);
  const renaming = editing?.mode === 'rename'
    && editing.entry?.ref.relativePath === entry.ref.relativePath;
  const transferable = !['junction', 'symlink'].includes(entry.kind);

  function activate(event: MouseEvent<HTMLButtonElement>) {
    if (consumeWorkspaceDragClick()) return;
    const path = entry.ref.relativePath;
    const additive = event.ctrlKey || event.metaKey;
    if (event.shiftKey) {
      const visiblePaths = visibleEntries(snapshot).map(item => item.ref.relativePath);
      const anchor = snapshot.selectionAnchorPath;
      const paths = selectionRange(visiblePaths, anchor, path, additive, snapshot.selectedPaths);
      store.setSelection(paths, path, anchor && visiblePaths.includes(anchor) ? anchor : path);
      return;
    }
    if (additive) {
      store.toggleSelection(entry);
      return;
    }
    store.select(entry);
    if (expandable) store.toggleDirectory(entry);
    else onOpen(entry.ref, 'pinned');
  }

  function navigate(event: KeyboardEvent<HTMLButtonElement>) {
    if (event.key === 'F2' && !['junction', 'symlink'].includes(entry.kind)) {
      event.preventDefault();
      beginEditing({ mode: 'rename', parent: entry.ref, entry });
      return;
    }
    const keys = ['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown', ' ', 'Enter'];
    if (!keys.includes(event.key)) return;
    const tree = event.currentTarget.closest<HTMLElement>('[data-workspace-tree]');
    if (!tree) return;
    const rows = [...tree.querySelectorAll<HTMLButtonElement>('[role="treeitem"]')]
      .filter(row => !row.disabled);
    const index = rows.indexOf(event.currentTarget);
    if (index < 0) return;
    const paths = visibleEntries(snapshot).map(item => item.ref.relativePath);
    const anchor = snapshot.selectionAnchorPath && paths.includes(snapshot.selectionAnchorPath)
      ? snapshot.selectionAnchorPath
      : entry.ref.relativePath;

    const selectAt = (targetIndex: number, extend: boolean) => {
      const targetPath = paths[targetIndex];
      const target = rows[targetIndex];
      if (!targetPath || !target) return;
      if (extend) {
        const range = selectionRange(paths, anchor, targetPath);
        store.setSelection(range, targetPath, anchor);
      } else {
        store.setSelection([targetPath], targetPath, targetPath);
      }
      target.focus();
    };

    if (event.key === 'Enter') {
      event.preventDefault();
      if (event.ctrlKey || event.metaKey) {
        if (event.shiftKey) store.toggleSelection(entry);
        return;
      }
      store.select(entry);
      if (expandable) store.toggleDirectory(entry);
      else onOpen(entry.ref, 'pinned');
      return;
    }
    if (event.key === ' ') {
      event.preventDefault();
      store.select(entry);
      if (expandable) store.toggleDirectory(entry);
      return;
    }
    if (event.key === 'ArrowRight') {
      event.preventDefault();
      if (expandable && !expanded) {
        store.select(entry);
        store.toggleDirectory(entry);
        return;
      }
      const childIndex = index + 1;
      if (expanded && rows[childIndex]?.dataset.treeParent === entry.ref.relativePath) {
        selectAt(childIndex, false);
      }
      return;
    }
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      if (expanded) {
        store.collapseDirectory(entry);
        store.setSelection([entry.ref.relativePath], entry.ref.relativePath, entry.ref.relativePath);
        return;
      }
      if (parentKey !== null) {
        const parentIndex = rows.findIndex(row => row.dataset.treeKey === parentKey);
        if (parentIndex >= 0) selectAt(parentIndex, false);
      }
      return;
    }

    let targetIndex = index;
    if (event.key === 'Home') targetIndex = 0;
    else if (event.key === 'End') targetIndex = rows.length - 1;
    else if (event.key === 'PageUp' || event.key === 'PageDown') {
      const scroller = event.currentTarget.closest<HTMLElement>('.explorer-scroll');
      const rowHeight = rows[0]?.getBoundingClientRect().height || 24;
      const page = Math.max(1, Math.floor((scroller?.clientHeight ?? rowHeight * 10) / rowHeight));
      targetIndex += event.key === 'PageUp' ? -page : page;
    } else {
      targetIndex += event.key === 'ArrowUp' ? -1 : 1;
    }
    targetIndex = Math.max(0, Math.min(rows.length - 1, targetIndex));
    event.preventDefault();
    if ((event.ctrlKey || event.metaKey) && !event.shiftKey) {
      rows[targetIndex]?.focus();
      return;
    }
    selectAt(targetIndex, event.shiftKey);
  }

  return <>
    {renaming ? <EntryInput
      depth={depth}
      mode="rename"
      initialValue={entry.name}
      onSubmit={async name => {
        const result = await store.renameEntry(entry, name);
        if (!result.ok) return result.error.message;
        onRenamed?.(result.value.renamedDocuments);
        finishEditing(result.value.entry.ref.relativePath);
        return null;
      }}
      onCancel={() => finishEditing(entry.ref.relativePath)}
    /> : <button
      type="button"
      className={`tree-row${cut ? ' tree-row-cut' : ''}`}
      role="treeitem"
      aria-level={depth + 1}
      aria-expanded={expandable ? expanded : undefined}
      aria-selected={selected}
      aria-current={current ? 'page' : undefined}
      title={entry.name}
      draggable={false}
      data-tree-key={entry.ref.relativePath}
      data-tree-parent={parentKey ?? ''}
      data-cut={cut || undefined}
      data-entry-drop-grant={expandable ? entry.ref.grantId : undefined}
      data-entry-drop-path={expandable ? entry.ref.relativePath : undefined}
      data-entry-drop-kind={expandable ? entry.kind : undefined}
      data-entry-drop-name={expandable ? snapshot.root?.displayPath ?? snapshot.root?.displayName ?? entry.name : undefined}
      data-git-color={gitColor ?? undefined}
      aria-description={gitColor ? `Git 状态：${gitColorDescriptions[gitColor] ?? gitColor}` : undefined}
      style={{ '--tree-depth': depth } as CSSProperties}
      onPointerDown={event => {
        if (!transferable || renaming) return;
        if (!snapshot.selectedPaths.includes(entry.ref.relativePath)
          && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
          store.select(entry);
        }
        const sources = dragSourcesFor(snapshot, entry);
        if (sources.length === 0) return;
        beginWorkspacePointerDrag(event, sources, {
          canDrop: target => canTransferEntries(sources, target),
          onDrop: (target, targetName, mode) => {
            const accepted = acceptedTransferEntries(sources, target);
            if (accepted.length > 0) requestTransfer(accepted, target, targetName, mode);
          },
        });
      }}
      data-drop-target={expandable ? true : undefined}
      onClick={activate}
      onDoubleClick={event => {
        if (event.ctrlKey || event.metaKey || event.shiftKey) return;
        if (!expandable && !['junction', 'symlink'].includes(entry.kind)) onOpen(entry.ref, 'pinned');
      }}
      onKeyDown={navigate}
    >
      <span className={`tree-chevron ${expandable ? '' : 'tree-chevron-empty'}`} aria-hidden="true">{expanded ? '▾' : '▸'}</span>
      <span className="tree-icon"><EntryIcon entry={entry} expanded={expanded} /></span>
      <span className="tree-name" title={gitColor ? `Git 状态：${gitColorDescriptions[gitColor] ?? gitColor}` : undefined}>{entry.name}</span>
      {entry.isReadOnly && <span className="tree-badge">只读</span>}
      {(entry.kind === 'junction' || entry.kind === 'symlink') && <span className="tree-badge">链接</span>}
    </button>}
    {expanded && <DirectoryContents
      reference={entry.ref}
      depth={depth + 1}
      parentKey={entry.ref.relativePath}
      snapshot={snapshot}
      currentReference={currentReference}
      onOpen={onOpen}
      requestTransfer={requestTransfer}
      onRenamed={onRenamed}
      editing={editing}
      beginEditing={beginEditing}
      finishEditing={finishEditing}
      store={store}
      cutPaths={cutPaths}
      gitStatus={gitStatus}
    />}
  </>;
}

function DirectoryContents({
  reference, depth, parentKey, snapshot, currentReference, onOpen, requestTransfer, editing, beginEditing,
  finishEditing, onRenamed, store, cutPaths, gitStatus,
}: DirectoryContentsProps) {
  const record = snapshot.records[reference.relativePath];
  const creating = editing && editing.mode !== 'rename'
    && editing.parent.relativePath === reference.relativePath;
  if (!record || (!record.loaded && !record.loading && !record.error)) return null;
  return <div role="group" className="tree-group">
    {record.loading && record.items.length === 0 && <p className="tree-state">正在读取…</p>}
    {record.error && <div className="tree-state tree-error" role="alert">
      <span>{record.error}</span>
      <button type="button" onClick={() => store.refresh(reference)}>重试</button>
    </div>}
    {record.items.map(entry => <div key={entry.id} role="none">
      <EntryRow
        entry={entry}
        depth={depth}
        parentKey={parentKey}
        snapshot={snapshot}
        currentReference={currentReference}
        onOpen={onOpen}
        requestTransfer={requestTransfer}
        onRenamed={onRenamed}
        editing={editing}
        beginEditing={beginEditing}
        finishEditing={finishEditing}
        store={store}
        cutPaths={cutPaths}
        gitStatus={gitStatus}
      />
    </div>)}
    {creating && record.loaded && !record.loading && !record.error && <EntryInput
      depth={depth}
      mode={editing.mode}
      onSubmit={async name => {
        const result = await store.createEntry(
          editing.parent,
          name,
          editing.mode === 'create-directory' ? 'directory' : 'file',
        );
        if (!result.ok) return result.error.message;
        finishEditing(result.value.ref.relativePath);
        if (result.value.kind === 'file') onOpen(result.value.ref, 'pinned');
        return null;
      }}
      onCancel={() => finishEditing(reference.relativePath)}
    />}
    {record.loaded && record.items.length === 0 && <p className="tree-state">此文件夹为空</p>}
    {record.nextCursor && <button
      type="button"
      className="tree-load-more"
      disabled={record.loading}
      onClick={() => store.loadMore(reference)}
    >{record.loading ? '正在加载…' : '加载更多'}</button>}
  </div>;
}

export function Explorer({ currentReference, autoLocate = false, onOpen, onOpenInNewWindow, onCompare, onRenamed, onTrash, onOpenMany, onCompareMany, onCopyPaths, onFavorite, onNotice, onReveal, onNewText, onChooseFile, onChooseFolder, onManageWorkspace, openEditors,
  mutationBlocked = false, gitStatus, store = workspace }: ExplorerProps) {
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const [editing, setEditing] = useState<EditingEntry | null>(null);
  const [focusPath, setFocusPath] = useState<string | null>(null);
  const [menuTarget, setMenuTarget] = useState<ExplorerMenuTarget | null>(null);
  const [filterOpen, setFilterOpen] = useState(false);
  const [sortMenu, setSortMenu] = useState<ExplorerMenuTarget | null>(null);
  const [rootCollapsed, setRootCollapsed] = useState(false);
  const [expandingAll, setExpandingAll] = useState(false);
  const [locateTick, setLocateTick] = useState(0);
  const [clipboard, setClipboard] = useState<FileClipboard | null>(null);
  const transfer = useFileTransfer(store, onRenamed);
  const root = snapshot.root;
  const sortLabel = snapshot.sort.key === 'name'
    ? snapshot.sort.direction === 'asc' ? '名称 A → Z' : '名称 Z → A'
    : snapshot.sort.key === 'modified'
      ? `修改时间 ${snapshot.sort.direction === 'desc' ? '新 → 旧' : '旧 → 新'}`
      : `创建时间 ${snapshot.sort.direction === 'desc' ? '新 → 旧' : '旧 → 新'}`;
  const [menuRoot, setMenuRoot] = useState(root?.grant.grantId);
  if (menuRoot !== root?.grant.grantId) {
    setMenuRoot(root?.grant.grantId);
    setMenuTarget(null);
    setSortMenu(null);
    setRootCollapsed(false);
  }
  const currentInRoot = snapshot.roots.some(item => currentReference?.grantId === item.grant.grantId);
  const createParent = creationParent(snapshot);
  const createRecord = createParent ? snapshot.records[createParent.relativePath] : null;
  const canCreate = Boolean(createParent && createRecord?.loaded
    && !createRecord.loading && !createRecord.error);
  const menuEntry = menuTarget?.path ? findDirectoryEntry(snapshot, menuTarget.path) : null;
  const menuEntries = (() => {
    if (!menuTarget?.path) return [] as DirectoryEntry[];
    if (!snapshot.selectedPaths.includes(menuTarget.path)) return menuEntry ? [menuEntry] : [];
    const selected = selectedVisibleEntries(snapshot);
    return selected.length > 0 ? selected : menuEntry ? [menuEntry] : [];
  })();
  const menuOperable = normalizeSelectedEntries(menuEntries);
  const menuFiles = menuEntries.filter(entry => entry.kind === 'file');
  const menuParent = menuTarget && root ? creationParent({ ...snapshot, selectedPath: menuTarget.path }) : null;
  const menuParentEntry = menuParent?.relativePath ? findDirectoryEntry(snapshot, menuParent.relativePath) : null;
  const editReason = mutationBlocked || editing ? '请先结束当前操作。' : null;
  const createReason = editReason ?? (!menuParent ? '请先打开文件夹。'
    : menuParentEntry?.isReadOnly || (menuParentEntry && menuParentEntry.kind !== 'directory') ? '此目录不支持新建。' : null);
  const renameReason = editReason ?? (menuEntries.length !== 1 ? '一次只能重命名一个项目。'
    : !menuEntry || ['junction', 'symlink'].includes(menuEntry.kind) ? '此项目不支持修改。' : null);
  const operationReason = editReason ?? (menuOperable.length === 0 ? '选中项不支持此操作。' : null);
  const cutPaths = clipboard?.mode === 'cut'
    ? new Set(clipboard.entries.map(entry => `${entry.ref.grantId}\0${entry.ref.relativePath}`))
    : null;

  function pasteTarget(): FileRef | null {
    if (!root) return null;
    const menuFocus = menuTarget?.path ? findDirectoryEntry(snapshot, menuTarget.path) : null;
    const primary = menuFocus ?? (snapshot.selectedPath ? findDirectoryEntry(snapshot, snapshot.selectedPath) : null);
    if (primary?.kind === 'directory') return primary.ref;
    if (primary) {
      const segments = primary.ref.relativePath.split('/');
      segments.pop();
      return { grantId: primary.ref.grantId, relativePath: segments.join('/') };
    }
    return root.grant;
  }

  function targetName(target: FileRef): string {
    if (!target.relativePath) return root?.displayName ?? '根目录';
    return findDirectoryEntry(snapshot, target.relativePath)?.name ?? target.relativePath;
  }

  function copyEntries(entries: readonly DirectoryEntry[], mode: 'copy' | 'cut') {
    const selected = normalizeSelectedEntries(entries);
    if (selected.length === 0) {
      onNotice?.('选中项中没有可复制的项目。');
      return;
    }
    setClipboard({ mode, entries: selected });
    onNotice?.(`已${mode === 'cut' ? '剪切' : '复制'} ${selected.length} 个项目。`);
  }

  function pasteEntries() {
    if (!clipboard) return;
    const target = pasteTarget();
    if (!target) {
      onNotice?.('没有可粘贴的目标文件夹。');
      return;
    }
    const sources = acceptedTransferEntries(normalizeSelectedEntries(clipboard.entries), target);
    if (sources.length === 0) {
      onNotice?.('没有可粘贴的项目；目标不能是来源自身或其子目录。');
      return;
    }
    const mode = clipboard.mode === 'cut' ? 'move' : 'copy';
    transfer.request(sources, target, targetName(target), mode, result => {
      if (clipboard.mode === 'cut') setClipboard(null);
      if (result.failed.length > 0 && mode === 'copy') {
        onNotice?.(`复制完成 ${result.succeeded.length} 项，${result.failed.length} 项失败。`);
      }
    });
  }

  function commandEntries(focusedPath: string | null): DirectoryEntry[] {
    if (focusedPath && snapshot.selectedPaths.includes(focusedPath)) {
      const selected = selectedVisibleEntries(snapshot);
      if (selected.length > 0) return selected;
    }
    if (focusedPath) {
      const focused = findDirectoryEntry(snapshot, focusedPath);
      if (focused) return [focused];
    }
    return selectedVisibleEntries(snapshot);
  }


  useEffect(() => {
    if (!autoLocate || !currentReference || !currentInRoot) return;
    void store.locate(currentReference).then(located => {
      if (!located) return;
      setRootCollapsed(false);
      setLocateTick(value => value + 1);
    });
  }, [autoLocate, currentReference, currentInRoot, store]);

  const lastCurrentKey = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    const key = currentReference ? `${currentReference.grantId}\0${currentReference.relativePath}` : null;
    if (lastCurrentKey.current === key) return;
    lastCurrentKey.current = key;
    if (autoLocate) return;
    const selected = store.getSnapshot().selectedPaths;
    if (selected.length === 0) return;
    const currentInActiveRoot = currentReference && snapshot.root?.grant.grantId === currentReference.grantId
      ? currentReference.relativePath : null;
    if (currentInActiveRoot !== null && selected.includes(currentInActiveRoot)) return;
    store.setSelection([], null, null);
  }, [autoLocate, currentReference, snapshot.root?.grant.grantId, store]);

  useEffect(() => {
    if (!snapshot.selectedPath) return;
    const frame = requestAnimationFrame(() => {
      const tree = document.querySelector<HTMLElement>('[data-workspace-tree]');
      const row = [...(tree?.querySelectorAll<HTMLElement>('[role="treeitem"]') ?? [])]
        .find(candidate => candidate.dataset.treeKey === snapshot.selectedPath);
      row?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    });
    return () => cancelAnimationFrame(frame);
  }, [snapshot.selectedPath, root?.grant.grantId, locateTick]);

  useEffect(() => {
    if (!focusPath) return;
    const frame = requestAnimationFrame(() => {
      const tree = document.querySelector<HTMLElement>('[data-workspace-tree]');
      const row = [...(tree?.querySelectorAll<HTMLButtonElement>('[role="treeitem"]') ?? [])]
        .find(candidate => candidate.dataset.treeKey === focusPath);
      row?.focus();
      setFocusPath(null);
    });
    return () => cancelAnimationFrame(frame);
  }, [focusPath, snapshot]);

  function beginEditing(next: EditingEntry) {
    setEditing(next);
  }

  function finishEditing(nextFocus?: string) {
    setEditing(null);
    if (nextFocus) setFocusPath(nextFocus);
  }

  function expandAll() {
    setRootCollapsed(false);
    setExpandingAll(true);
    void store.expandAll().finally(() => setExpandingAll(false));
  }

  function collapseAll() {
    setExpandingAll(false);
    store.collapseAll();
  }

  function locateCurrent() {
    if (!currentReference || !currentInRoot) return;
    void store.locate(currentReference).then(located => {
      if (!located) return;
      setRootCollapsed(false);
      setLocateTick(value => value + 1);
    });
  }

  function beginCreate(mode: 'create-file' | 'create-directory', parent = createParent) {
    if (!parent || mutationBlocked || editing) return;
    if (parent.relativePath) {
      const entry = findDirectoryEntry(snapshot, parent.relativePath);
      if (entry?.kind === 'directory' && !snapshot.expanded[parent.relativePath]) {
        store.toggleDirectory(entry);
      }
    }
    if (snapshot.records[parent.relativePath]?.error) store.refresh(parent);
    setEditing({ mode, parent });
  }

  function showMenu(event: MouseEvent<HTMLElement> | KeyboardEvent<HTMLElement>) {
    if (!(event.target instanceof Element) || event.target.closest('input, textarea, [role="menu"]')) return;
    const row = event.target.closest<HTMLElement>('[role="treeitem"]');
    // Keep native menus on controls such as filters and the inline name editor.
    if (!row && event.target.closest('button, label, summary, details') && !event.target.closest('.tree-root-label')) return;
    event.preventDefault(); event.stopPropagation();
    const path = row?.dataset.treeKey ?? null;
    const entry = path ? findDirectoryEntry(snapshot, path) : null;
    if (entry && !snapshot.selectedPaths.includes(entry.ref.relativePath)) store.select(entry);
    const origin = row ?? event.target.closest<HTMLElement>('.tree-root-label') ?? event.currentTarget;
    const bounds = origin.getBoundingClientRect();
    let x = bounds.left + 12;
    let y = bounds.top + Math.min(bounds.height, 28);
    if ('clientX' in event && (event.clientX !== 0 || event.clientY !== 0)) {
      x = event.clientX; y = event.clientY;
    }
    setMenuTarget({ path, grantId: root?.grant.grantId ?? null, origin,
      x, y });
  }

  function selectAllVisible() {
    const visible = rootCollapsed ? [] : visibleEntries(snapshot);
    const paths = visible.map(entry => entry.ref.relativePath);
    if (paths.length === 0) return;
    const primary = snapshot.selectedPath && paths.includes(snapshot.selectedPath)
      ? snapshot.selectedPath : paths.at(-1)!;
    store.setSelection(paths, primary, paths[0]!);
  }

  return <section className="workspace-explorer" aria-label="文件树" tabIndex={-1} onContextMenu={showMenu} onKeyDown={event => {
    if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) { showMenu(event); return; }
    if (!(event.target instanceof HTMLElement)) return;
    const inTree = event.target.closest('[data-workspace-tree], .tree-root-row');
    if (!inTree) return;
    if (event.target.closest('input, textarea, [contenteditable="true"]')) return;
    const modifier = event.ctrlKey || event.metaKey;
    const rowPath = event.target.closest<HTMLElement>('[role="treeitem"]')?.dataset.treeKey ?? null;
    if (modifier && event.key.toLowerCase() === 'a') {
      event.preventDefault();
      selectAllVisible();
      return;
    }
    if (event.key === 'Escape') {
      if (snapshot.selectedPaths.length === 0) return;
      event.preventDefault();
      store.setSelection([], null, null);
      return;
    }
    if (event.key === 'Delete') {
      if (editing || mutationBlocked || !onTrash) return;
      const targets = normalizeSelectedEntries(commandEntries(rowPath));
      if (targets.length > 0) {
        event.preventDefault();
        onTrash(targets);
      }
      return;
    }
    if (modifier && (event.key.toLowerCase() === 'c' || event.key.toLowerCase() === 'x')) {
      if (editing || mutationBlocked) return;
      const targets = commandEntries(rowPath).filter(isOperationEntry);
      if (targets.length === 0) return;
      event.preventDefault();
      copyEntries(targets, event.key.toLowerCase() === 'x' ? 'cut' : 'copy');
      return;
    }
    if (modifier && event.key.toLowerCase() === 'v') {
      if (editing || mutationBlocked || !clipboard) return;
      event.preventDefault();
      pasteEntries();
    }
  }}>
    <div className="explorer-heading explorer-titlebar">
      <h2 className="sidebar-title">资源管理器</h2>
      {snapshot.selectedPaths.length > 0 && <span className="tree-selection-count" aria-live="polite">
        已选择 {snapshot.selectedPaths.length} 项
      </span>}
      <div className="explorer-actions">
        {root && <button type="button" className="icon-button compact" disabled={!canCreate || !!editing}
          onClick={() => beginCreate('create-file')} aria-label="新建文件" title="新建文件">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 3h8l4 4v14H6ZM14 3v5h5M12 11v6M9 14h6" /></svg>
        </button>}
        {root && <button type="button" className="icon-button compact" disabled={!canCreate || !!editing}
          onClick={() => beginCreate('create-directory')} aria-label="新建文件夹" title="新建文件夹">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7V5h7l2 2h9v13H3ZM3 9h18M12 12v5M9.5 14.5h5" /></svg>
        </button>}
        {root && <button type="button" className="icon-button compact" disabled={!!editing}
          onClick={() => store.refresh()} aria-label="刷新目录树" title="刷新">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 11a8 8 0 1 0-2.3 5.7M20 5v6h-6" /></svg>
        </button>}
        {root && <button type="button" className="icon-button compact" aria-label="文件筛选" title="文件筛选" onClick={() => setFilterOpen(true)}
          data-active={snapshot.showHidden || snapshot.filters.include.length > 0 || snapshot.filters.exclude.length > 0 || !snapshot.filters.respectGitignore || snapshot.filters.followDirectoryLinks}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 5h18l-7 8v6l-4 2v-8Z" /></svg>
        </button>}
        {root && <button type="button" className="icon-button compact" aria-label="文件排序" title={`排序方式：${sortLabel}`}
          aria-haspopup="menu" data-active={snapshot.sort.key !== 'name' || snapshot.sort.direction !== 'asc'}
          onClick={event => {
            const bounds = event.currentTarget.getBoundingClientRect();
            setSortMenu({ path: null, grantId: root?.grant.grantId ?? null, origin: event.currentTarget,
              x: bounds.left, y: bounds.bottom });
          }}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h9M4 12h6M4 18h3M17 5v14M14 16l3 3 3-3" /></svg>
        </button>}
        <button type="button" className="icon-button compact" aria-label="资源管理器更多操作" title="更多操作" aria-haspopup="menu" onClick={event => {
          const bounds = event.currentTarget.getBoundingClientRect();
          setMenuTarget({ path: null, grantId: root?.grant.grantId ?? null, origin: event.currentTarget, x: bounds.left, y: bounds.bottom });
        }}><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="1" /><circle cx="12" cy="12" r="1" /><circle cx="19" cy="12" r="1" /></svg></button>
      </div>
    </div>
    <div className="explorer-scroll">
    {openEditors}
    {!root && <div className="explorer-empty">
      <h3>尚未打开文件夹</h3>
    {onChooseFolder && <div className="explorer-open-actions">
      <button type="button" className="plain-button" disabled={mutationBlocked} onClick={onChooseFolder}>打开文件夹…</button>
    </div>}
    </div>}
    {root && <>
      {snapshot.roots.length > 1 && <label className="explorer-root-picker"><span className="visually-hidden">切换文件夹</span>
        <select aria-label="切换文件夹" value={root.grant.grantId} onChange={event => store.activateRoot(event.currentTarget.value)}>
          {snapshot.roots.map(item => <option key={item.grant.grantId} value={item.grant.grantId}>{item.displayName}</option>)}
        </select>
      </label>}
      <div className="tree-root-row">
        <button type="button" className="tree-root-label" data-drop-target="true" aria-expanded={!rootCollapsed}
          data-entry-drop-grant={root.grant.grantId} data-entry-drop-path="" data-entry-drop-kind="directory"
          data-entry-drop-name={root.displayPath ?? root.displayName}
          onClick={() => { if (consumeWorkspaceDragClick()) return; setRootCollapsed(value => !value); }}
          title={root.displayPath ?? root.displayName}><span aria-hidden="true">{rootCollapsed ? '▸' : '▾'}</span><span className="tree-root-name">{root.displayName}</span></button>
        <div className="tree-root-actions" role="group" aria-label="文件夹树操作">
          <button type="button" className="icon-button compact" disabled={!!editing || expandingAll}
            aria-busy={expandingAll || undefined} aria-label="展开所有文件夹"
            title={expandingAll ? '正在展开所有文件夹…' : '展开所有文件夹'} onClick={expandAll}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 7 6 5 6-5M6 13l6 5 6-5" /></svg>
          </button>
          <button type="button" className="icon-button compact"
            disabled={!!editing || Object.keys(snapshot.expanded).length === 0}
            aria-label="收起所有文件夹" title="收起所有文件夹" onClick={collapseAll}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 11 6-5 6 5M6 17l6-5 6 5" /></svg>
          </button>
          <button type="button" className="icon-button compact" disabled={!!editing || !currentInRoot}
            aria-label="定位当前文件" title={!currentInRoot ? '当前文件不属于工作区。' : '定位当前文件'} onClick={locateCurrent}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="6" /><path d="M12 2v3M12 19v3M2 12h3M19 12h3" /></svg>
          </button>
        </div>
      </div>
      {snapshot.rootError ? <details className="explorer-problem">
        <summary>⚠ 文件夹暂不可用</summary><p>{snapshot.rootError}</p>
        <button type="button" className="plain-button" onClick={() => store.refresh()}>重新读取</button>
      </details> : null}
      <div className="tree" role="tree" aria-label={`${root.displayName} 文件树`} aria-multiselectable="true" data-workspace-tree hidden={rootCollapsed}>
        <DirectoryContents
          reference={root.grant}
          depth={0}
          parentKey={null}
          snapshot={snapshot}
          currentReference={currentReference}
          onOpen={onOpen}
          requestTransfer={transfer.request}
          onRenamed={onRenamed}
          editing={editing}
          beginEditing={beginEditing}
          finishEditing={finishEditing}
          store={store}
          cutPaths={cutPaths}
          gitStatus={gitStatus}
        />
      </div>
    </>}
    </div>
    {root && filterOpen && <FilterRules key={root.grant.grantId} filters={snapshot.filters} onChange={filters => store.setFilters(filters)}
      showHidden={snapshot.showHidden} onShowHidden={value => store.setShowHidden(value)} onClose={() => {
        setFilterOpen(false);
        requestAnimationFrame(() => document.querySelector<HTMLButtonElement>('[aria-label="文件筛选"]')?.focus());
      }} />}
    {root && sortMenu && sortMenu.grantId === root.grant.grantId && <ExplorerContextMenu
      target={sortMenu} label="文件排序" onClose={() => setSortMenu(null)} sections={[
        [
          { id: 'sort-name-asc', title: '名称 A → Z', checked: snapshot.sort.key === 'name' && snapshot.sort.direction === 'asc',
            run: () => store.setSort({ key: 'name', direction: 'asc' }) },
          { id: 'sort-name-desc', title: '名称 Z → A', checked: snapshot.sort.key === 'name' && snapshot.sort.direction === 'desc',
            run: () => store.setSort({ key: 'name', direction: 'desc' }) },
        ],
        [
          { id: 'sort-modified-desc', title: '修改时间 新 → 旧', checked: snapshot.sort.key === 'modified' && snapshot.sort.direction === 'desc',
            run: () => store.setSort({ key: 'modified', direction: 'desc' }) },
          { id: 'sort-modified-asc', title: '修改时间 旧 → 新', checked: snapshot.sort.key === 'modified' && snapshot.sort.direction === 'asc',
            run: () => store.setSort({ key: 'modified', direction: 'asc' }) },
        ],
        [
          { id: 'sort-created-desc', title: '创建时间 新 → 旧', checked: snapshot.sort.key === 'created' && snapshot.sort.direction === 'desc',
            run: () => store.setSort({ key: 'created', direction: 'desc' }) },
          { id: 'sort-created-asc', title: '创建时间 旧 → 新', checked: snapshot.sort.key === 'created' && snapshot.sort.direction === 'asc',
            run: () => store.setSort({ key: 'created', direction: 'asc' }) },
        ],
      ]} />}
    {transfer.view}
    {menuTarget && menuTarget.grantId === (root?.grant.grantId ?? null) && <ExplorerContextMenu
      target={menuTarget} onClose={() => setMenuTarget(null)} sections={[
        ...(menuEntry?.kind === 'file' && menuEntries.length === 1 ? [[
          { id: 'open', title: '打开文件', run: () => onOpen(menuEntry.ref, 'pinned') },
          ...(onOpenInNewWindow ? [{ id: 'open-new-window', title: '在新窗口打开',
            run: () => onOpenInNewWindow(menuEntry) }] : []),
          ...(onCompare ? [{ id: 'compare-with', title: '与文件比较…',
            run: () => onCompare(menuEntry) }] : []),
          ...(onReveal ? [{ id: 'reveal', title: '在文件资源管理器中显示',
            disabledReason: ['junction', 'symlink'].includes(menuEntry.kind) ? '链接项不支持在资源管理器中定位。' : null,
            run: () => onReveal(menuEntry) }] : []),
        ]]
          : menuEntry?.kind === 'directory' && menuEntries.length === 1 ? [[
            { id: 'expand', title: snapshot.expanded[menuEntry.ref.relativePath] ? '折叠文件夹' : '展开文件夹',
              run: () => store.toggleDirectory(menuEntry) },
            ...(onReveal ? [{ id: 'reveal', title: '在文件资源管理器中打开',
              disabledReason: ['junction', 'symlink'].includes(menuEntry.kind) ? '链接项不支持在资源管理器中定位。' : null,
              run: () => onReveal(menuEntry) }] : []),
          ]] : []),
        ...(menuFiles.length > 1 && onOpenMany ? [[
          { id: 'open-selected', title: `打开所选 ${menuFiles.length} 个文件`, run: () => onOpenMany(menuFiles) },
        ]] : []),
        ...(menuFiles.length === 2 && menuEntries.length === 2 && onCompareMany ? [[
          { id: 'compare-selected', title: '比较所选文件', run: () => onCompareMany(menuFiles) },
        ]] : []),
        [
          ...(onManageWorkspace ? [{ id: 'manage-workspace', title: '工作区管理…', run: onManageWorkspace }] : []),
          { id: 'filter-files', title: '文件筛选…', disabledReason: !root ? '请先打开文件夹。' : null, run: () => setFilterOpen(true) },
          { id: 'locate-current', title: '定位当前文件', disabledReason: !currentInRoot ? '当前文件不属于工作区。' : null,
            run: () => { if (currentReference) void store.locate(currentReference); } },
          { id: 'create-file', title: '新建文件…', disabledReason: createReason, run: () => beginCreate('create-file', menuParent) },
          { id: 'create-directory', title: '新建文件夹…', disabledReason: createReason, run: () => beginCreate('create-directory', menuParent) },
          ...(onNewText ? [{ id: 'new-text', title: '新建未命名文本', disabledReason: editReason, run: onNewText }] : []),
          { id: 'paste-entries', title: '粘贴', binding: 'Ctrl+V',
            disabledReason: editReason ?? (!clipboard ? '剪贴板中没有项目。' : !pasteTarget() ? '请先打开文件夹。' : null),
            run: pasteEntries },
        ],
        ...(menuEntries.length > 0 ? [[
          { id: 'copy-entries', title: '复制', binding: 'Ctrl+C', disabledReason: operationReason,
            run: () => copyEntries(menuOperable, 'copy') },
          { id: 'cut-entries', title: '剪切', binding: 'Ctrl+X', disabledReason: operationReason,
            run: () => copyEntries(menuOperable, 'cut') },
        ]] : []),
        ...(menuFiles.length > 0 && onFavorite ? [[
          { id: 'favorite', title: menuFiles.length === 1 ? '收藏文件' : `收藏所选 ${menuFiles.length} 个文件`,
            disabledReason: menuEntries.length !== menuFiles.length ? '只能收藏文件。' : null,
            run: () => onFavorite(menuFiles) },
        ]] : []),
        ...(menuEntries.length > 0 && onCopyPaths ? [[
          { id: 'copy-path', title: '复制路径', disabledReason: !root?.displayPath ? '当前文件夹没有可用路径。' : null,
            run: () => onCopyPaths(menuEntries, false) },
          { id: 'copy-relative-path', title: '复制相对路径',
            run: () => onCopyPaths(menuEntries, true) },
        ]] : []),
        ...(menuEntry ? [[
          { id: 'rename', title: '重命名…', binding: 'F2', disabledReason: renameReason,
            run: () => beginEditing({ mode: 'rename', parent: menuEntry.ref, entry: menuEntry }) },
          ...(onTrash ? [{ id: 'trash', title: '移至回收站', binding: 'Delete',
            disabledReason: operationReason, run: () => onTrash(menuOperable) }] : []),
        ]] : []),
        [
          ...(onChooseFile ? [{ id: 'choose-file', title: '打开其他文件…', disabledReason: editReason, run: onChooseFile }] : []),
          ...(onChooseFolder && !menuEntry ? [{ id: 'choose-folder', title: '打开文件夹…', disabledReason: editReason, run: onChooseFolder }] : []),
          { id: 'refresh', title: '刷新目录', disabledReason: editReason ?? (!root ? '请先打开文件夹。' : null),
            run: () => store.refresh(menuParent) },
        ],
      ]} />}
  </section>;
}
