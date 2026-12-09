import type { DirectoryEntry } from '../../shared/contracts/files';
import type { WorkspaceSnapshot } from './store';

/** Returns entries in the same depth-first order as the rendered tree. */
export function visibleEntries(snapshot: WorkspaceSnapshot): DirectoryEntry[] {
  const entries: DirectoryEntry[] = [];
  function visit(relativePath: string) {
    const record = snapshot.records[relativePath];
    if (!record) return;
    for (const entry of record.items) {
      entries.push(entry);
      if (entry.kind === 'directory' && snapshot.expanded[entry.ref.relativePath]) {
        visit(entry.ref.relativePath);
      }
    }
  }
  visit('');
  return entries;
}

/** Resolves the current selection against the currently loaded records. */
export function selectedEntries(snapshot: WorkspaceSnapshot): DirectoryEntry[] {
  const byPath = new Map<string, DirectoryEntry>();
  for (const record of Object.values(snapshot.records)) {
    for (const entry of record.items) byPath.set(entry.ref.relativePath, entry);
  }
  return snapshot.selectedPaths
    .map(path => byPath.get(path))
    .filter((entry): entry is DirectoryEntry => entry !== undefined);
}

/** Resolves selected entries in the same order as the rendered tree. */
export function selectedVisibleEntries(snapshot: WorkspaceSnapshot): DirectoryEntry[] {
  const selected = new Set(snapshot.selectedPaths);
  return visibleEntries(snapshot).filter(entry => selected.has(entry.ref.relativePath));
}

export function isOperationEntry(entry: DirectoryEntry): boolean {
  return entry.kind !== 'junction' && entry.kind !== 'symlink';
}

export function selectionRange(
  visiblePaths: readonly string[],
  anchorPath: string | null,
  targetPath: string,
  additive = false,
  currentPaths: readonly string[] = [],
): string[] {
  const targetIndex = visiblePaths.indexOf(targetPath);
  if (targetIndex < 0) return additive ? [...currentPaths] : [];
  const anchorIndex = anchorPath ? visiblePaths.indexOf(anchorPath) : -1;
  const range = anchorIndex < 0
    ? [targetPath]
    : visiblePaths.slice(Math.min(anchorIndex, targetIndex), Math.max(anchorIndex, targetIndex) + 1);
  return additive ? [...new Set([...currentPaths, ...range])] : range;
}

/**
 * Drops links (not transferable), duplicate paths and children whose selected
 * parent directory would already move or copy the same entry.
 */
export function normalizeSelectedEntries(entries: readonly DirectoryEntry[]): DirectoryEntry[] {
  const seen = new Set<string>();
  const unique = entries.filter(entry => {
    if (!isOperationEntry(entry)) return false;
    const key = `${entry.ref.grantId}\0${entry.ref.relativePath}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const selectedDirectories = new Set(unique
    .filter(entry => entry.kind === 'directory')
    .map(entry => `${entry.ref.grantId}\0${entry.ref.relativePath}`));
  return unique.filter(entry => {
    const segments = entry.ref.relativePath.split('/');
    for (let index = 1; index < segments.length; index += 1) {
      const ancestor = `${entry.ref.grantId}\0${segments.slice(0, index).join('/')}`;
      if (selectedDirectories.has(ancestor)) return false;
    }
    return true;
  });
}

export function normalizeTransferEntries(entries: readonly DirectoryEntry[]): DirectoryEntry[] {
  return normalizeSelectedEntries(entries);
}

/** A drag started on a selected row drags the whole selection; otherwise only that row. */
export function dragSourcesFor(snapshot: WorkspaceSnapshot, entry: DirectoryEntry): DirectoryEntry[] {
  const selected = snapshot.selectedPaths.includes(entry.ref.relativePath)
    ? selectedEntries(snapshot)
    : [entry];
  return normalizeTransferEntries(selected);
}
