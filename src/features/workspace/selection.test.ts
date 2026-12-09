import { describe, expect, it } from 'vitest';
import type { DirectoryEntry, FileRef } from '../../shared/contracts/files';
import type { DirectoryRecord, WorkspaceSnapshot } from './store';
import {
  dragSourcesFor, normalizeTransferEntries, selectedEntries, selectedVisibleEntries, selectionRange, visibleEntries,
} from './selection';

const grantId = 'grant' as FileRef['grantId'];

function entry(name: string, kind: DirectoryEntry['kind'] = 'file', relativePath = name): DirectoryEntry {
  return {
    id: relativePath,
    ref: { grantId, relativePath },
    name,
    kind,
    isHidden: false,
    isReadOnly: false,
    revision: 'a'.repeat(64),
  };
}

function record(items: DirectoryEntry[]): DirectoryRecord {
  return { items, nextCursor: null, loaded: true, loading: false, error: null };
}

function snapshot(overrides: Partial<WorkspaceSnapshot> = {}): WorkspaceSnapshot {
  return {
    root: null,
    roots: [],
    records: {},
    expanded: {},
    selectedPath: null,
    selectedPaths: [],
    selectionAnchorPath: null,
    showHidden: false,
    rootError: null,
    filters: { include: [], exclude: [], respectGitignore: true, followDirectoryLinks: false },
    sort: { key: 'name', direction: 'asc' },
    syncStatus: { kind: 'ready', message: null },
    ...overrides,
  };
}

const alpha = entry('alpha.txt', 'file', 'alpha.txt');
const beta = entry('beta.txt', 'file', 'beta.txt');
const charlie = entry('charlie.txt', 'file', 'charlie.txt');
const folder = entry('folder', 'directory', 'folder');
const nested = entry('nested.txt', 'file', 'folder/nested.txt');

describe('workspace selection', () => {
  it('flattens visible rows in tree order and skips collapsed descendants', () => {
    const collapsed = snapshot({
      records: { '': record([folder, alpha, beta]), folder: record([nested]) },
    });
    expect(visibleEntries(collapsed).map(item => item.ref.relativePath))
      .toEqual(['folder', 'alpha.txt', 'beta.txt']);

    const expanded = snapshot({
      records: { '': record([folder, alpha, beta]), folder: record([nested]) },
      expanded: { folder: true },
    });
    expect(visibleEntries(expanded).map(item => item.ref.relativePath))
      .toEqual(['folder', 'folder/nested.txt', 'alpha.txt', 'beta.txt']);
  });

  it('builds inclusive ranges in either direction and supports additive ranges', () => {
    const visible = ['alpha.txt', 'beta.txt', 'charlie.txt', 'folder'];
    expect(selectionRange(visible, 'alpha.txt', 'charlie.txt')).toEqual(['alpha.txt', 'beta.txt', 'charlie.txt']);
    expect(selectionRange(visible, 'charlie.txt', 'alpha.txt')).toEqual(['alpha.txt', 'beta.txt', 'charlie.txt']);
    expect(selectionRange(visible, 'beta.txt', 'folder', true, ['alpha.txt']))
      .toEqual(['alpha.txt', 'beta.txt', 'charlie.txt', 'folder']);
    expect(selectionRange(visible, null, 'beta.txt')).toEqual(['beta.txt']);
  });

  it('resolves selected paths against loaded entries', () => {
    const selected = snapshot({
      records: { '': record([alpha, beta]) },
      selectedPaths: ['beta.txt', 'missing.txt', 'alpha.txt'],
    });
    expect(selectedEntries(selected).map(item => item.ref.relativePath)).toEqual(['beta.txt', 'alpha.txt']);
  });

  it('resolves selected entries in visible tree order', () => {
    const selected = snapshot({
      records: { '': record([folder, alpha, beta]), folder: record([nested]) },
      expanded: { folder: true },
      selectedPaths: ['beta.txt', 'folder/nested.txt', 'alpha.txt'],
    });
    expect(selectedVisibleEntries(selected).map(item => item.ref.relativePath))
      .toEqual(['folder/nested.txt', 'alpha.txt', 'beta.txt']);
  });

  it('filters links, duplicates and nested selections before transfer', () => {
    const link = { ...alpha, kind: 'symlink' as const, id: 'link' };
    const duplicateFolder = { ...folder, id: 'folder-duplicate' };
    expect(normalizeTransferEntries([folder, nested, duplicateFolder, link, alpha]))
      .toEqual([folder, alpha]);
  });

  it('drags the whole selection only when the starting row is selected', () => {
    const state = snapshot({
      records: { '': record([alpha, beta, folder]), folder: record([nested]) },
      expanded: { folder: true },
      selectedPath: 'beta.txt',
      selectedPaths: ['alpha.txt', 'folder', 'folder/nested.txt', 'beta.txt'],
      selectionAnchorPath: 'alpha.txt',
    });
    expect(dragSourcesFor(state, alpha).map(item => item.ref.relativePath))
      .toEqual(['alpha.txt', 'folder', 'beta.txt']);
    expect(dragSourcesFor(state, charlie).map(item => item.ref.relativePath))
      .toEqual(['charlie.txt']);
  });
});
