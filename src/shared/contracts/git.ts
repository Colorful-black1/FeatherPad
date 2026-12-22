import type { FileRef } from './files';

export const gitChangeStates = [
  'unmodified', 'modified', 'type-changed', 'added', 'deleted', 'renamed', 'copied', 'unmerged', 'untracked',
] as const;
export type GitChangeState = typeof gitChangeStates[number];

export interface GitStatusEntry {
  rootId: string;
  path: string;
  index: GitChangeState;
  worktree: GitChangeState;
  conflicted: boolean;
  ignored: boolean;
  directory: boolean;
}

export interface GitStatusSnapshot {
  available: boolean;
  message: string | null;
  entries: GitStatusEntry[];
}

export type GitStatusColor = 'ignored' | 'unstaged' | 'staged' | 'untracked' | 'conflict';

export interface GitStatusRequest {
  roots: readonly FileRef[];
}
