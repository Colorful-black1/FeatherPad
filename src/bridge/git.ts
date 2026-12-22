import type { FileRef } from '../shared/contracts/files';
import {
  gitChangeStates,
  type GitChangeState,
  type GitStatusEntry,
  type GitStatusSnapshot,
} from '../shared/contracts/git';
import { callCommand, isRecord } from './invoke';

const isChangeState = (value: unknown): value is GitChangeState =>
  gitChangeStates.includes(value as GitChangeState);
const text = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= max && !value.includes('\0');

function isStatusEntry(value: unknown): value is GitStatusEntry {
  return isRecord(value) && text(value.rootId, 128) && text(value.path, 4096)
    && isChangeState(value.index) && isChangeState(value.worktree)
    && typeof value.conflicted === 'boolean'
    && typeof value.ignored === 'boolean'
    && typeof value.directory === 'boolean';
}

function isStatusSnapshot(value: unknown): value is GitStatusSnapshot {
  return isRecord(value) && typeof value.available === 'boolean'
    && (value.message === null || (typeof value.message === 'string' && value.message.length <= 8192))
    && Array.isArray(value.entries) && value.entries.length <= 20_000
    && value.entries.every(isStatusEntry);
}

export const gitBridge = {
  status: (roots: readonly FileRef[]) =>
    callCommand('git_status', { roots }, isStatusSnapshot),
};

export type GitBridge = typeof gitBridge;
