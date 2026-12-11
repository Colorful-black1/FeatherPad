import { expect, it } from 'vitest';
import type { DocumentId } from '../../shared/contracts/files';
import {
  markdownDocumentIdentity, markdownViewStorageKey, MarkdownViewStateStore,
} from './view-state';

function storage(raw?: string) {
  const values = new Map<string, string>();
  if (raw !== undefined) values.set(markdownViewStorageKey, raw);
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    values,
  };
}

it('keeps primary and secondary modes independent and restores them from storage', () => {
  const target = storage();
  const store = new MarkdownViewStateStore(target);
  expect(store.load('primary', 'file:note')).toMatchObject({ state: null, exact: false });
  store.save('primary', 'file:note', { mode: 'read', ratio: 60, syncScroll: false });
  store.save('secondary', 'file:note', { mode: 'split', ratio: 70, syncScroll: true });

  expect(store.load('primary', 'file:note')).toMatchObject({
    exact: true, state: { mode: 'read', ratio: 60, syncScroll: false },
  });
  expect(store.load('secondary', 'file:note')).toMatchObject({
    exact: true, state: { mode: 'split', ratio: 70, syncScroll: true },
  });

  const restored = new MarkdownViewStateStore(target);
  expect(restored.load('primary', 'file:note').state).toMatchObject({ mode: 'read', ratio: 60 });
  expect(restored.load('secondary', 'file:note').state).toMatchObject({ mode: 'split', ratio: 70 });
});

it('falls back to the document state for a group that has not been used yet', () => {
  const store = new MarkdownViewStateStore(storage());
  store.save('primary', 'file:note', { mode: 'read', ratio: 50, syncScroll: true });
  expect(store.load('secondary', 'file:note')).toMatchObject({
    exact: false, state: { mode: 'read', ratio: 50, syncScroll: true },
  });
});

it('rejects damaged records without losing the ability to use in-memory state', () => {
  const store = new MarkdownViewStateStore(storage('{broken'));
  expect(store.load('primary', 'file:note').warning).toContain('记录无效');
  store.save('primary', 'file:note', { mode: 'split', ratio: 50, syncScroll: true });
  expect(store.load('primary', 'file:note').state).toMatchObject({ mode: 'split' });
});

it('bounds persisted view entries', () => {
  const target = storage();
  const store = new MarkdownViewStateStore(target);
  for (let index = 0; index < 300; index++) {
    store.save('primary', `file:${index}`, { mode: 'read', ratio: 50, syncScroll: true });
  }
  const saved = JSON.parse(target.values.get(markdownViewStorageKey)!) as { entries: unknown[] };
  expect(saved.entries.length).toBeLessThanOrEqual(256);
  expect(saved.entries.length).toBeGreaterThan(0);
});

it('derives a durable identity from the native file identity before falling back to path or document id', () => {
  const summary = { id: 'document-id' as DocumentId, displayPath: 'C:/Docs/Note.md' };
  expect(markdownDocumentIdentity({ summary, source: { canonicalIdentity: 'a'.repeat(64) } }))
    .toBe(`file:${'a'.repeat(64)}`);
  expect(markdownDocumentIdentity({ summary, source: null })).toBe('path:c:\\docs\\note.md');
  expect(markdownDocumentIdentity({ summary: { ...summary, displayPath: null }, source: null }))
    .toBe('document:document-id');
});
