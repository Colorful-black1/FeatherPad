import type { DocumentId } from '../../shared/contracts/files';
import type { MarkdownMode } from '../../shared/ui/view-preferences';

export interface MarkdownViewState {
  mode: MarkdownMode;
  ratio: number;
  syncScroll: boolean;
}

export interface MarkdownIdentitySource {
  summary: { id: DocumentId; displayPath: string | null };
  source: { canonicalIdentity?: string } | null;
}

export interface LoadedMarkdownViewState {
  state: MarkdownViewState | null;
  exact: boolean;
  warning: string | null;
}

export interface MarkdownViewStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

interface StoredEntry extends MarkdownViewState {
  key: string;
  updatedAt: number;
}

export const markdownViewStorageKey = 'featherpad.view.markdown-views.v1';
const maximumEntries = 256;
const maximumBytes = 32 * 1024;
const maximumKeyLength = 4096 + 16;
const minimumRatio = 25;
const maximumRatio = 75;

function browserStorage(): MarkdownViewStorage | null {
  try { return typeof window === 'undefined' ? null : window.localStorage; } catch { return null; }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function isMode(value: unknown): value is MarkdownMode {
  return value === 'source' || value === 'read' || value === 'split';
}

function isState(value: unknown): value is MarkdownViewState {
  if (!isRecord(value)) return false;
  const ratio = value.ratio;
  return isMode(value.mode) && typeof ratio === 'number' && Number.isFinite(ratio)
    && ratio >= minimumRatio && ratio <= maximumRatio && typeof value.syncScroll === 'boolean';
}

function normalizedState(state: MarkdownViewState): MarkdownViewState {
  return {
    mode: state.mode,
    ratio: Math.max(minimumRatio, Math.min(maximumRatio, Math.round(state.ratio))),
    syncScroll: state.syncScroll,
  };
}

function encodedBytes(value: unknown) {
  return new TextEncoder().encode(JSON.stringify(value)).byteLength;
}

function viewKey(group: 'primary' | 'secondary', identity: string) {
  return `view:${group}:${identity}`;
}

function documentKey(identity: string) {
  return `document:${identity}`;
}

/**
 * View modes belong to a view, not to the application. The canonical file
 * identity keeps the preference across renames and restarts; the path/document
 * fallbacks keep unsaved and legacy documents usable without a native identity.
 */
export function markdownDocumentIdentity(document: MarkdownIdentitySource): string {
  if (document.source?.canonicalIdentity) return `file:${document.source.canonicalIdentity}`;
  if (document.summary.displayPath) {
    return `path:${document.summary.displayPath.replaceAll('/', '\\').toLocaleLowerCase()}`;
  }
  return `document:${document.summary.id}`;
}

export class MarkdownViewStateStore {
  private cache = new Map<string, StoredEntry>();
  private loaded = false;
  private warning: string | null = null;

  constructor(private readonly storage: MarkdownViewStorage | null = browserStorage()) {}

  load(group: 'primary' | 'secondary', identity: string): LoadedMarkdownViewState {
    this.ensureLoaded();
    const exact = this.cache.get(viewKey(group, identity));
    const entry = exact ?? this.cache.get(documentKey(identity));
    return {
      state: entry ? { mode: entry.mode, ratio: entry.ratio, syncScroll: entry.syncScroll } : null,
      exact: !!exact,
      warning: this.warning,
    };
  }

  save(group: 'primary' | 'secondary', identity: string, state: MarkdownViewState): string | null {
    this.ensureLoaded();
    const next = normalizedState(state);
    const updatedAt = Date.now();
    for (const key of [viewKey(group, identity), documentKey(identity)]) {
      this.cache.set(key, { key, ...next, updatedAt });
    }
    this.trim();
    return this.persist();
  }

  private ensureLoaded() {
    if (this.loaded) return;
    this.loaded = true;
    if (!this.storage) {
      this.warning = 'Markdown视图状态无法保存，本次运行内仍会记住各文档模式。';
      return;
    }
    let raw: string | null;
    try { raw = this.storage.getItem(markdownViewStorageKey); } catch {
      this.warning = 'Markdown视图状态无法读取，本次运行内仍会记住各文档模式。';
      return;
    }
    if (raw === null) return;
    try {
      const value: unknown = JSON.parse(raw);
      if (!isRecord(value) || value.schemaVersion !== 1 || !Array.isArray(value.entries)
        || value.entries.length > maximumEntries) throw new Error('invalid');
      const next = new Map<string, StoredEntry>();
      for (const candidate of value.entries) {
        if (!isRecord(candidate) || typeof candidate.key !== 'string'
          || candidate.key.length === 0 || candidate.key.length > maximumKeyLength
          || typeof candidate.updatedAt !== 'number' || !Number.isFinite(candidate.updatedAt)
          || !isState(candidate)) throw new Error('invalid');
        next.set(candidate.key, { key: candidate.key, mode: candidate.mode,
          ratio: candidate.ratio, syncScroll: candidate.syncScroll, updatedAt: candidate.updatedAt });
      }
      this.cache = next;
      this.trim();
    } catch {
      this.cache.clear();
      this.warning = 'Markdown视图状态记录无效，已使用默认模式。';
    }
  }

  private trim() {
    const ordered = [...this.cache.values()].sort((left, right) => right.updatedAt - left.updatedAt);
    for (const entry of ordered.slice(maximumEntries)) this.cache.delete(entry.key);
    const remaining = [...this.cache.values()].sort((left, right) => left.updatedAt - right.updatedAt);
    while (remaining.length > 0 && encodedBytes(remaining) > maximumBytes) {
      const oldest = remaining.shift()!;
      this.cache.delete(oldest.key);
    }
  }

  private persist(): string | null {
    if (!this.storage) return this.warning;
    try {
      this.storage.setItem(markdownViewStorageKey, JSON.stringify({ schemaVersion: 1, entries: [...this.cache.values()] }));
      this.warning = null;
      return null;
    } catch {
      this.warning = 'Markdown视图状态未能保存，本次运行内仍会记住各文档模式。';
      return this.warning;
    }
  }
}

export const markdownViewStates = new MarkdownViewStateStore();
