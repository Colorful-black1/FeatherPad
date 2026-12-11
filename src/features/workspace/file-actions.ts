import type { DirectoryEntry, FileRef } from '../../shared/contracts/files';
import type { WorkspaceRoot, WorkspaceSnapshot } from './store';

const illegalCharacters = /[<>:"/\\|?*]/;
const reservedNames = new Set(['CON', 'PRN', 'AUX', 'NUL', 'CONIN$', 'CONOUT$']);

export function validateWindowsName(name: string): string | null {
  if (name.length === 0) return '名称不能为空。';
  if (name.length > 255) return '名称不能超过255个字符。';
  if (name.endsWith('.') || name.endsWith(' ')) return '名称不能以点或空格结尾。';
  if (illegalCharacters.test(name) || [...name].some(character => character.charCodeAt(0) < 32)) {
    return '名称不能包含 < > : " / \\ | ? * 或控制字符。';
  }
  const base = name.split('.')[0]?.toUpperCase() ?? '';
  if (reservedNames.has(base)
    || /^(COM|LPT)[1-9¹²³]$/u.test(base)) {
    return `“${base}”是Windows保留设备名。`;
  }
  return null;
}

export function findDirectoryEntry(snapshot: WorkspaceSnapshot, relativePath: string): DirectoryEntry | null {
  for (const record of Object.values(snapshot.records)) {
    const found = record.items.find(entry => entry.ref.relativePath === relativePath);
    if (found) return found;
  }
  return null;
}

/** Resolves the absolute display path of a tree entry under the active root. */
export function entryDisplayPath(root: WorkspaceRoot | null, entry: DirectoryEntry): string | null {
  const base = root?.displayPath;
  if (!base) return null;
  const separator = base.includes('\\') ? '\\' : '/';
  return `${base.replace(/[\\/]+$/, '')}${separator}${entry.ref.relativePath.split('/').join(separator)}`;
}

function normalizeDisplayPath(value: string): string {
  return value
    .replace(/^\\\\\?\\UNC\\/i, '\\\\')
    .replace(/^\\\\\?\\/, '')
    .replace(/\\/g, '/')
    .replace(/\/+$/, '');
}

/**
 * Maps a native file display path back to an authorized workspace root. Opening
 * a file from Explorer uses a file-level grant, so its grant id cannot be
 * compared with the root grant directly.
 */
export function workspaceReferenceForDisplayPath(
  roots: readonly WorkspaceRoot[],
  displayPath: string | null | undefined,
): FileRef | null {
  if (!displayPath) return null;
  const target = normalizeDisplayPath(displayPath);
  if (!target) return null;
  const targetLower = target.toLowerCase();
  let match: { root: WorkspaceRoot; relativePath: string } | null = null;
  for (const root of roots) {
    if (!root.displayPath) continue;
    const base = normalizeDisplayPath(root.displayPath);
    if (!base) continue;
    const baseLower = base.toLowerCase();
    if (!targetLower.startsWith(`${baseLower}/`)) continue;
    if (match && normalizeDisplayPath(match.root.displayPath ?? '').length >= base.length) continue;
    const relativePath = target.slice(base.length + 1);
    if (!relativePath) continue;
    match = { root, relativePath };
  }
  return match ? { grantId: match.root.grant.grantId, relativePath: match.relativePath } : null;
}

export function creationParent(snapshot: WorkspaceSnapshot): FileRef | null {
  const root = snapshot.root;
  if (!root) return null;
  if (!snapshot.selectedPath) return root.grant;
  const selected = findDirectoryEntry(snapshot, snapshot.selectedPath);
  if (selected?.kind === 'directory') return selected.ref;
  const segments = snapshot.selectedPath.split('/').filter(Boolean);
  segments.pop();
  return {
    grantId: root.grant.grantId,
    relativePath: segments.join('/'),
  };
}

export function entryExtension(name: string): string | null {
  const dot = name.lastIndexOf('.');
  return dot > 0 && dot < name.length - 1 ? name.slice(dot) : null;
}

export function rebaseRelativePath(path: string, from: string, to: string): string | null {
  if (path !== from && !path.startsWith(`${from}/`)) return null;
  return `${to}${path.slice(from.length)}`;
}
