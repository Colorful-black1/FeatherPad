import { expect, it } from 'vitest';
import type { DirectoryEntry } from '../../shared/contracts/files';
import type { WorkspaceRoot } from './store';
import { entryDisplayPath, entryExtension, rebaseRelativePath, validateWindowsName, workspaceReferenceForDisplayPath } from './file-actions';

it('rejects Windows reserved devices, illegal characters and ambiguous trailing characters', () => {
  for (const name of ['', 'CON', 'nul.txt', 'COM1', 'LPT¹.md', 'bad:name', 'bad/name', 'end.', 'end ', 'x'.repeat(256)]) {
    expect(validateWindowsName(name), name).not.toBeNull();
  }
  for (const name of ['普通 文件.txt', '.hidden', 'CONSOLE.txt', 'COM10.log', 'name.中']) {
    expect(validateWindowsName(name), name).toBeNull();
  }
});

it('preserves rename extensions and remaps only descendant paths', () => {
  expect(entryExtension('archive.tar.gz')).toBe('.gz');
  expect(entryExtension('.gitignore')).toBeNull();
  expect(rebaseRelativePath('folder/child.txt', 'folder', 'renamed')).toBe('renamed/child.txt');
  expect(rebaseRelativePath('folder', 'folder', 'renamed')).toBe('renamed');
  expect(rebaseRelativePath('folderish/file.txt', 'folder', 'renamed')).toBeNull();
});

it('builds a full display path for copy path actions', () => {
  const root = { grant: { grantId: 'grant', relativePath: '' }, displayName: 'root',
    displayPath: 'E:\\projects\\alpha' } as unknown as WorkspaceRoot;
  const entry = { ref: { grantId: 'grant', relativePath: 'folder/中文.txt' } } as DirectoryEntry;
  expect(entryDisplayPath(root, entry)).toBe('E:\\projects\\alpha\\folder\\中文.txt');
  expect(entryDisplayPath(null, entry)).toBeNull();
});

it('maps an externally opened display path back to a workspace root', () => {
  const root = (grantId: string, displayPath: string) => ({ grant: { grantId, relativePath: '' },
    displayName: grantId, displayPath }) as unknown as WorkspaceRoot;
  const outer = root('outer', 'E:\\Work');
  const inner = root('inner', 'E:\\Work\\nested');
  expect(workspaceReferenceForDisplayPath([outer], 'E:\\Work\\folder\\file.txt'))
    .toEqual({ grantId: 'outer', relativePath: 'folder/file.txt' });
  expect(workspaceReferenceForDisplayPath([outer], 'e:/work/Folder/File.TXT'))
    .toEqual({ grantId: 'outer', relativePath: 'Folder/File.TXT' });
  expect(workspaceReferenceForDisplayPath([outer], '\\\\?\\E:\\Work\\folder\\file.txt'))
    .toEqual({ grantId: 'outer', relativePath: 'folder/file.txt' });
  expect(workspaceReferenceForDisplayPath([outer, inner], 'E:\\Work\\nested\\file.txt'))
    .toEqual({ grantId: 'inner', relativePath: 'file.txt' });
  expect(workspaceReferenceForDisplayPath([outer], 'E:\\Work2\\file.txt')).toBeNull();
  expect(workspaceReferenceForDisplayPath([outer], 'E:\\Work')).toBeNull();
});
