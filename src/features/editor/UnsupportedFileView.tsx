import { useEffect, useRef } from 'react';
import type { DocumentId } from '../../shared/contracts/files';
import type { DocumentRegistry } from './documents';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(1)} GB`;
}

export function UnsupportedFileView({ registry, id, group, autoFocus }: {
  registry: DocumentRegistry; id: DocumentId; group: 'primary' | 'secondary'; autoFocus: boolean;
}) {
  const record = registry.getDocument(id);
  const root = useRef<HTMLElement>(null);
  useEffect(() => {
    if (autoFocus) root.current?.focus();
  }, [autoFocus]);
  if (!record) return null;
  const size = record.source?.metadata.sizeBytes;
  return <section ref={root} className="document-view unsupported-file-view" role="tabpanel"
    id={`panel-${group}-${id}`} tabIndex={-1}
    aria-label={`${group === 'primary' ? '主编辑组' : '第二编辑组'}：不支持此文件类型：${record.summary.title}`}>
    <header className="document-heading">
      <span>{record.summary.displayPath ?? record.summary.title}</span>
      <span>不支持 · 只读</span>
    </header>
    <div className="unsupported-file-body">
      <svg className="unsupported-file-icon" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M6 3h8l4 4v14H6ZM14 3v5h5" />
        <path d="M9 12h6M9 15h6M9 18h4" />
        <path d="m4 4 16 16" />
      </svg>
      <h2>不支持此类文件类型</h2>
      <p className="unsupported-file-name">{record.summary.title}</p>
      <p className="unsupported-file-detail">
        轻羽没有载入或修改此文件的正文{size === undefined ? '' : `（${formatBytes(size)}）`}。请使用对应的应用程序打开。
      </p>
    </div>
  </section>;
}
