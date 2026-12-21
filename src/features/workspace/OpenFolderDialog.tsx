import { useEffect, useRef } from 'react';
import type { FileRef } from '../../shared/contracts/files';

export interface OpenFolderTarget {
  grant: FileRef;
  displayName: string;
}

export function OpenFolderDialog({ target, busy, onOpenInCurrent, onOpenInNew, onCancel }: {
  target: OpenFolderTarget;
  busy: boolean;
  onOpenInCurrent: () => void;
  onOpenInNew: () => void;
  onCancel: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    element.showModal();
    cancel.current?.focus();
    return () => element.close();
  }, []);

  return <dialog ref={dialog} className="trash-dialog close-dialog open-folder-dialog"
    aria-labelledby="open-folder-title" aria-describedby="open-folder-description"
    onCancel={event => { event.preventDefault(); if (!busy) onCancel(); }}>
    <header><h2 id="open-folder-title">打开文件夹</h2></header>
    <div className="trash-body">
      <p id="open-folder-description">要在哪里打开“{target.displayName}”？</p>
    </div>
    <footer>
      <button type="button" className="primary-button" disabled={busy} onClick={onOpenInCurrent}>当前窗口</button>
      <button type="button" className="plain-button" disabled={busy} onClick={onOpenInNew}>新窗口</button>
      <button ref={cancel} type="button" className="plain-button" disabled={busy} onClick={onCancel}>取消</button>
    </footer>
  </dialog>;
}
