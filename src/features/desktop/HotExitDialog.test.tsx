import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { HotExitDialog } from './HotExitDialog';
import type { HotExitSnapshot } from './hot-exit';

function snapshot(overrides: Partial<HotExitSnapshot> = {}): HotExitSnapshot {
  return { phase: 'failed', error: null, failedDocumentIds: [], ...overrides };
}

function render(value: HotExitSnapshot) {
  return renderToStaticMarkup(<HotExitDialog snapshot={value}
    onRetry={async () => {}} onSaveAs={async () => null}
    onDiscard={async () => {}} onStay={() => {}} />);
}

describe('HotExitDialog', () => {
  it('keeps return-to-editor available while the exit is still preparing', () => {
    const html = render(snapshot({ phase: 'preparing' }));
    const stay = html.match(/<button[^>]*>返回编辑器<\/button>/)?.[0] ?? '';
    expect(stay).not.toContain('disabled');
    expect(html).toContain('如果长时间没有完成，可以点击“返回编辑器”取消这次退出');
    expect(html).toContain('正在安全退出');
  });

  it('keeps return-to-editor and retry available after a failure', () => {
    const html = render(snapshot({ error: '窗口关闭请求超时未确认。' }));
    const stay = html.match(/<button[^>]*>返回编辑器<\/button>/)?.[0] ?? '';
    const retry = html.match(/<button[^>]*>重试安全退出<\/button>/)?.[0] ?? '';
    expect(stay).not.toContain('disabled');
    expect(retry).not.toContain('disabled');
    expect(html).toContain('窗口关闭请求超时未确认。');
    expect(html).toContain('无法完成安全退出');
  });
});
