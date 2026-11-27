import type {
  DirectoryEntry, FileRef, RenamedDocument, ResultEnvelope, TransferEntryResult, TransferMode,
} from '../../shared/contracts/files';

export interface TransferFailure {
  source: DirectoryEntry;
  message: string;
  code?: string;
}

export interface TransferBatchResult {
  attempted: number;
  succeeded: TransferEntryResult[];
  failed: TransferFailure[];
  renamedDocuments: RenamedDocument[];
}

export interface TransferProgress {
  completed: number;
  total: number;
  source: DirectoryEntry;
}

export type TransferOperation = (
  source: DirectoryEntry,
  target: FileRef,
  mode: TransferMode,
) => Promise<ResultEnvelope<TransferEntryResult>>;

/**
 * Runs independent transfer requests in order. It deliberately does not claim
 * atomicity: completed items stay completed and every failure is reported.
 */
export async function transferEntries(
  sources: readonly DirectoryEntry[],
  target: FileRef,
  mode: TransferMode,
  transfer: TransferOperation,
  onProgress?: (progress: TransferProgress) => void,
): Promise<TransferBatchResult> {
  const result: TransferBatchResult = {
    attempted: 0, succeeded: [], failed: [], renamedDocuments: [],
  };
  for (const source of sources) {
    result.attempted += 1;
    try {
      const response = await transfer(source, target, mode);
      if (response.ok) {
        result.succeeded.push(response.value);
        result.renamedDocuments.push(...response.value.renamedDocuments);
      } else {
        result.failed.push({ source, message: response.error.message, code: response.error.code });
      }
    } catch (error) {
      result.failed.push({
        source,
        message: error instanceof Error ? error.message : '操作失败，请重试。',
      });
    }
    onProgress?.({ completed: result.attempted, total: sources.length, source });
  }
  return result;
}
