import { describe, expect, it } from 'vitest';
import type {
  DirectoryEntry, DocumentId, FileRef, ResultEnvelope, TransferEntryResult,
} from '../../shared/contracts/files';
import { transferEntries, type TransferProgress } from './transfer-batch';

const grantId = 'grant' as FileRef['grantId'];
const target = { grantId, relativePath: 'target' } as FileRef;

function entry(name: string): DirectoryEntry {
  return {
    id: name,
    ref: { grantId, relativePath: name },
    name,
    kind: 'file',
    isHidden: false,
    isReadOnly: false,
    revision: 'a'.repeat(64),
  };
}

function result(source: DirectoryEntry, renamed: boolean): TransferEntryResult {
  return {
    entry: { ...source, ref: { grantId, relativePath: `target/${source.name}` } },
    renamedDocuments: renamed ? [{
      documentId: `document-${source.name}` as DocumentId,
      ref: { grantId, relativePath: `target/${source.name}` },
      displayPath: `E:\\fixture\\target\\${source.name}`,
    }] : [],
    mode: 'move',
    sourceRemoved: true,
  };
}

describe('transferEntries', () => {
  it('continues after per-item failures and aggregates successes', async () => {
    const sources = [entry('a.txt'), entry('b.txt'), entry('c.txt')];
    const calls: string[] = [];
    const progress: TransferProgress[] = [];
    const outcome = await transferEntries(sources, target, 'move', async (source): Promise<ResultEnvelope<TransferEntryResult>> => {
      calls.push(source.name);
      if (source.name === 'b.txt') {
        return { ok: false, error: { code: 'CONFLICT', message: '目标已存在。', retryable: false } };
      }
      return { ok: true, value: result(source, source.name === 'a.txt') };
    }, update => progress.push(update));

    expect(calls).toEqual(['a.txt', 'b.txt', 'c.txt']);
    expect(outcome.succeeded.map(item => item.entry.name)).toEqual(['a.txt', 'c.txt']);
    expect(outcome.failed).toHaveLength(1);
    expect(outcome.failed[0]).toMatchObject({ message: '目标已存在。', code: 'CONFLICT' });
    expect(outcome.renamedDocuments).toHaveLength(1);
    expect(progress.map(item => [item.completed, item.total])).toEqual([[1, 3], [2, 3], [3, 3]]);
  });

  it('records thrown requests as item failures without stopping the rest', async () => {
    const sources = [entry('a.txt'), entry('b.txt')];
    const outcome = await transferEntries(sources, target, 'copy', async source => {
      if (source.name === 'a.txt') throw new Error('IPC 中断');
      return { ok: true, value: { ...result(source, false), mode: 'copy', sourceRemoved: false } };
    });

    expect(outcome.succeeded).toHaveLength(1);
    expect(outcome.failed[0]?.source.name).toBe('a.txt');
    expect(outcome.failed[0]?.message).toBe('IPC 中断');
  });
});
