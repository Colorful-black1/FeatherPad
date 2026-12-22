import { useEffect, useRef, useState } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import type { FileRef } from '../../shared/contracts/files';
import { terminalBridge } from '../../bridge/terminal';
import '@xterm/xterm/css/xterm.css';

function terminalTheme(dark: boolean) {
  const styles = getComputedStyle(document.documentElement);
  const token = (name: string, fallback: string) => styles.getPropertyValue(name).trim() || fallback;
  return {
    background: token('--bg-editor', dark ? '#1e1e1e' : '#ffffff'),
    foreground: token('--text-primary', dark ? '#d4d4d4' : '#1f1f1f'),
    cursor: token('--accent', dark ? '#4daafc' : '#0e639c'),
    cursorAccent: token('--bg-editor', dark ? '#1e1e1e' : '#ffffff'),
    selectionBackground: token('--cm-selection', dark ? '#264f78' : '#add6ff'),
  };
}

export default function TerminalPanel({ root, rootName, dark, onClose }: {
  root: FileRef;
  rootName: string;
  dark: boolean;
  onClose: () => void;
}) {
  const container = useRef<HTMLDivElement>(null);
  const terminalRef = useRef<Terminal | null>(null);
  const fitRef = useRef<(() => void) | null>(null);
  const rootRef = useRef(root);
  const darkRef = useRef(dark);
  const [shell, setShell] = useState('');

  useEffect(() => { rootRef.current = root; }, [root]);
  useEffect(() => { darkRef.current = dark; }, [dark]);

  useEffect(() => {
    const element = container.current;
    if (!element) return;
    let disposed = false;
    let opened = false;
    const sessionId = crypto.randomUUID();
    const unlisteners: (() => void)[] = [];
    const terminal = new Terminal({
      cursorBlink: true,
      fontFamily: '"Cascadia Mono", Consolas, "Microsoft YaHei UI", monospace',
      fontSize: 13,
      lineHeight: 1.25,
      scrollback: 2000,
      theme: terminalTheme(darkRef.current),
    });
    const fitAddon = new FitAddon();
    terminal.loadAddon(fitAddon);
    terminal.open(element);
    terminalRef.current = terminal;

    const fit = () => {
      if (element.clientWidth <= 0 || element.clientHeight <= 0) return;
      try {
        fitAddon.fit();
      } catch {
        return;
      }
      if (opened) void terminalBridge.resize(sessionId, terminal.cols, terminal.rows);
    };
    fitRef.current = fit;
    const observer = new ResizeObserver(fit);
    observer.observe(element);
    fit();

    const dataDisposable = terminal.onData(data => {
      if (!disposed) void terminalBridge.write(sessionId, data);
    });

    void (async () => {
      const [stopOutput, stopExit] = await Promise.all([
        terminalBridge.listenOutput(sessionId, data => {
          if (!disposed) terminal.write(data);
        }),
        terminalBridge.listenExit(sessionId, code => {
          if (disposed) return;
          const suffix = code === null ? '' : ` · 代码 ${code}`;
          terminal.write(`\r\n\x1b[90m[终端已退出${suffix}]\x1b[0m\r\n`);
        }),
      ]);
      if (disposed) {
        stopOutput();
        stopExit();
        return;
      }
      unlisteners.push(stopOutput, stopExit);
      const result = await terminalBridge.open(sessionId, rootRef.current, terminal.cols, terminal.rows);
      if (disposed) {
        void terminalBridge.close(sessionId);
        return;
      }
      if (!result.ok) {
        terminal.write(`\r\n\x1b[31m无法打开终端：${result.error.message}\x1b[0m\r\n`);
        return;
      }
      opened = true;
      setShell(result.value.shell);
      fit();
      terminal.focus();
    })().catch(() => {
      if (!disposed) terminal.write('\r\n\x1b[31m终端初始化失败，请关闭后重试。\x1b[0m\r\n');
    });

    requestAnimationFrame(() => { if (!disposed) terminal.focus(); });

    return () => {
      disposed = true;
      dataDisposable.dispose();
      observer.disconnect();
      for (const stop of unlisteners) stop();
      terminalRef.current = null;
      fitRef.current = null;
      terminal.dispose();
      void terminalBridge.close(sessionId);
    };
  }, []);

  useEffect(() => {
    const terminal = terminalRef.current;
    if (!terminal) return;
    terminal.options.theme = terminalTheme(dark);
  }, [dark]);

  return <section className="terminal-panel" aria-label="终端">
    <header className="terminal-panel-heading">
      <div className="terminal-panel-title">
        <h2>终端</h2>
        <small title={rootName}>{rootName}{shell ? ` · ${shell}` : ''}</small>
      </div>
      <div className="terminal-panel-actions">
        <button type="button" className="terminal-close-button" aria-label="关闭终端" title="关闭终端"
          onClick={onClose}>×</button>
      </div>
    </header>
    <div ref={container} className="terminal-container" />
  </section>;
}
