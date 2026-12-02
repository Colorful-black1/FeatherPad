export type DocumentId = string & { readonly __documentId: unique symbol };
export type GrantId = string & { readonly __grantId: unique symbol };
export type DiskRevision = string & { readonly __diskRevision: unique symbol };

export const errorCodes = [
  'NOT_FOUND', 'PERMISSION_DENIED', 'OUT_OF_SCOPE', 'IS_BINARY', 'TOO_LARGE',
  'CONFLICT', 'ENCODING_REQUIRED', 'LOSSY_ENCODING', 'DISK_FULL', 'TRASH_UNAVAILABLE', 'READ_ONLY',
  'INVALID_INPUT', 'INVALID_PATTERN', 'CANCELLED', 'UNSUPPORTED', 'BUSY',
  'PARTIAL_FAILURE', 'SESSION_INCOMPLETE', 'IPC_UNAVAILABLE', 'INTERNAL',
] as const;

export interface AppError {
  code: typeof errorCodes[number];
  message: string;
  retryable: boolean;
}
export type ResultEnvelope<T> = { ok: true; value: T } | { ok: false; error: AppError };
export interface FileRef { grantId: GrantId; relativePath: string }
export interface ChosenFiles {
  grants: FileRef[];
  failures: { selectionIndex: number; error: AppError }[];
}
export interface ChosenFolder {
  grant: FileRef | null;
  displayName: string | null;
}
export interface TextFormat {
  encoding: string;
  bom: 'none' | 'utf8' | 'utf16le' | 'utf16be';
  lineEnding: 'lf' | 'crlf' | 'mixed';
}
export interface SaveRequest {
  readonly documentId: DocumentId;
  readonly requestId: string;
  readonly documentVersion: number;
  readonly expectedDiskRevision: DiskRevision;
  readonly text: string;
  readonly format: Readonly<TextFormat>;
  readonly newlineMap?: { readonly documentVersion: number; readonly endings: readonly ('lf' | 'crlf' | 'cr')[] };
}
export interface SaveAck {
  documentVersion: number;
  diskRevision: DiskRevision;
  savedAt: string;
  sizeBytes: number;
}
export interface SaveAsRequest extends Omit<SaveRequest, 'expectedDiskRevision'> {
  readonly intent?: 'save-as' | 'copy';
}
export interface SaveAsAck {
  documentId: DocumentId;
  ref: FileRef;
  metadata: OpenDocument['metadata'];
  ack: SaveAck;
}
export interface FileMetadata {
  displayPath: string;
  sizeBytes: number;
  modifiedAt: string;
  isReadOnly: boolean;
  diskRevision: DiskRevision;
}
export interface TextChunk {
  byteStart: number;
  byteEnd: number;
  firstLine: number;
  text: string;
  hasMore: boolean;
}
export type OpenMode = 'normal' | 'head-preview' | 'text-preview';
export interface OpenDocumentBase {
  documentId: DocumentId;
  canonicalIdentity?: string;
  writeOwnerWindowId?: string | null;
  writable?: boolean;
  ref: FileRef;
  metadata: FileMetadata;
  format: TextFormat;
  warnings: string[];
}
export interface ResourceImage {
  mime: 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp' | 'image/svg+xml';
  dataBase64: string; sizeBytes: number; width: number | null; height: number | null;
}
export type OpenDocument = OpenDocumentBase & (
  | { mode: 'image-readonly'; content: { kind: 'image'; image: ResourceImage } }
  | { mode: 'unsupported-readonly'; content: { kind: 'unsupported' } }
  | {
    mode: 'normal' | 'degraded';
    content: {
      kind: 'text';
      text: string;
      newlineMap: { documentVersion: number; endings: ('lf' | 'crlf' | 'cr')[] };
    };
  }
  | {
    mode: 'large-readonly';
    content: {
      kind: 'chunked';
      handleId: string;
      initialChunk: TextChunk;
      totalBytes: number;
    };
  }
  | {
    mode: 'head-preview';
    content: {
      kind: 'head';
      text: string;
      previewBytes: number;
      totalBytes: number;
      truncated: true;
    };
  }
  | {
    mode: 'text-preview';
    content: {
      kind: 'head';
      text: string;
      previewBytes: number;
      totalBytes: number;
      truncated: boolean;
    };
  }
);
export interface ReleaseDocumentResult { released: boolean }

export interface DiscardRecoveryRequest {
  readonly documentId: DocumentId;
  readonly throughVersion: number;
}
export interface DiscardRecoveryResult extends DiscardRecoveryRequest { discarded: true }

export interface WriteRecoverySnapshotRequest {
  readonly documentId: DocumentId;
  readonly documentVersion: number;
  readonly reason: 'periodic' | 'hot-exit';
  readonly baseDiskRevision?: DiskRevision;
  readonly text: string;
  readonly format: Readonly<TextFormat>;
  readonly newlineMap?: {
    readonly documentVersion: number;
    readonly endings: readonly ('lf' | 'crlf' | 'cr')[];
  };
}
export interface RecoverySnapshotAck {
  documentId: DocumentId;
  durableVersion: number;
  receiptId: string;
  writtenAt: string;
}

export interface RecoveryEntry {
  receiptId: string;
  reason: 'before-trash' | 'periodic' | 'hot-exit';
  documentId: DocumentId;
  bufferVersion: number;
  sourcePath: string | null;
  sourceRevision: DiskRevision | null;
  format: TextFormat;
  newlineMap: {
    documentVersion: number;
    endings: ('lf' | 'crlf' | 'cr')[];
  } | null;
  bodyBytes: number;
  bodySha256: string;
  createdAt: string;
}
export interface RecoveryInventory {
  entries: RecoveryEntry[];
  failures: { entryId: string; message: string }[];
  startupWarnings: string[];
  storageBytes: number;
  saveTransactions: SaveTransactionCandidate[];
}
export interface SaveTransactionCandidate {
  receiptId: string;
  displayName: string;
  bufferVersion: number;
  bodyBytes: number;
}
export interface LoadedSaveTransaction {
  receiptId: string;
  displayName: string;
  text: string;
  format: TextFormat;
  newlineMap: { documentVersion: 1; endings: ('lf' | 'crlf' | 'cr')[] };
}
export interface LoadRecoveryEntryRequest {
  readonly receiptId: string;
}
export interface LoadedRecoveryEntry {
  entry: RecoveryEntry;
  text: string;
}

export interface SessionBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}
export interface SessionSelection {
  anchor: number;
  head: number;
}
export interface SessionView {
  viewId: string;
  bufferVersion: number;
  documentId: DocumentId;
  recoveryReceiptId: string | null;
  fileRef: FileRef | null;
  diskRevision: DiskRevision | null;
  openMode: OpenMode;
  encodingOverride?: string;
  title: string;
  displayPath: string | null;
  isPreview: boolean;
  dirty: boolean;
  selection: SessionSelection[];
  scrollAnchor: number;
}
export interface SessionGroup {
  groupId: 'primary' | 'secondary';
  viewIds: string[];
}
export interface SessionWindow {
  windowId: string;
  bounds: SessionBounds;
  rootIds: string[];
  rootLabels: string[];
  activeViewId: string | null;
  groups: SessionGroup[];
  views: SessionView[];
}
export interface SessionManifest {
  schemaVersion: 1;
  sessionId: string;
  windows: SessionWindow[];
  recoverySnapshotRefs: string[];
  persistedAt: string;
}
export interface SessionLoadResult {
  session: SessionManifest | null;
  warning: string | null;
  restoredGrantIds: string[];
}
export interface SessionSaveResult {
  saved: true;
  persistedAt: string;
}
export interface LoadSessionRequest {
  restoreGrantIds?: readonly string[];
}
export interface SessionClearResult {
  cleared: true;
}

export interface ReadChunkRequest {
  documentId: DocumentId;
  handleId: string;
  expectedDiskRevision: DiskRevision;
  byteOffset: number;
  maxBytes: number;
}
export interface DirectoryEntry {
  id: string;
  ref: FileRef;
  name: string;
  kind: 'file' | 'directory' | 'symlink' | 'junction';
  isHidden: boolean;
  isReadOnly: boolean;
  revision: string;
  modifiedAt?: string | null;
  createdAt?: string | null;
}
export interface DirectoryPage {
  items: DirectoryEntry[];
  nextCursor: string | null;
}
export interface ListDirectoryRequest {
  ref: FileRef;
  cursor?: string;
  limit?: number;
  showHidden?: boolean;
}
export interface CreateEntryRequest {
  parent: FileRef;
  name: string;
  kind: 'file' | 'directory';
  requestId: string;
}
export interface RenameEntryRequest {
  ref: FileRef;
  newName: string;
  expectedRevision?: string;
  requestId: string;
}
export interface RenamedDocument {
  documentId: DocumentId;
  ref: FileRef;
  displayPath: string;
}
export interface RenameEntryResult {
  entry: DirectoryEntry;
  renamedDocuments: RenamedDocument[];
}
export type TransferMode = 'move' | 'copy';
export interface TransferEntryRequest {
  source: FileRef;
  targetParent: FileRef;
  mode: TransferMode;
  expectedRevision: string;
  requestId: string;
}
export interface TransferEntryResult {
  entry: DirectoryEntry;
  renamedDocuments: RenamedDocument[];
  mode: TransferMode;
  sourceRemoved: boolean;
}

export interface TrashImpactRequest { ref: FileRef; expectedRevision: string }
export interface TrashDocument { documentId: DocumentId; displayPath: string; canSnapshot: boolean }
export interface TrashImpact {
  ref: FileRef;
  displayPath: string;
  kind: 'file' | 'directory';
  revision: string;
  identity: string;
  affectedDocuments: TrashDocument[];
}
export interface TrashEntryRequest {
  ref: FileRef;
  expectedRevision: string;
  expectedIdentity: string;
  requestId: string;
  affectedDocumentIds: DocumentId[];
  snapshots: SaveRequest[];
}
export interface TrashEntryResult {
  trashed: true;
  receiptId: string;
  missingDocumentIds: DocumentId[];
  drafts: { documentId: DocumentId; documentVersion: number; receiptId: string }[];
}
