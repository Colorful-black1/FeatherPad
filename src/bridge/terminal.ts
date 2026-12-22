import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import type { FileRef, ResultEnvelope } from '../shared/contracts/files';
import { callCommand, isRecord } from './invoke';

export interface TerminalOpenResult {
  sessionId: string;
  shell: string;
}

export interface TerminalAck {
  completed: boolean;
}

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const base64Pattern = /^[A-Za-z0-9+/]*={0,2}$/;

function isOpenResult(value: unknown): value is TerminalOpenResult {
  return isRecord(value) && typeof value.sessionId === 'string' && uuidPattern.test(value.sessionId)
    && typeof value.shell === 'string' && value.shell.length > 0 && value.shell.length <= 64;
}

function isAck(value: unknown): value is TerminalAck {
  return isRecord(value) && value.completed === true;
}

function decodeBase64(value: string): Uint8Array | null {
  if (value.length === 0 || value.length > 128 * 1024 || value.length % 4 !== 0
    || !base64Pattern.test(value)) return null;
  try {
    const binary = atob(value);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
    return bytes;
  } catch {
    return null;
  }
}

export const terminalBridge = {
  open: (sessionId: string, root: FileRef, cols: number, rows: number): Promise<ResultEnvelope<TerminalOpenResult>> =>
    callCommand('terminal_open', { sessionId, root, cols, rows }, isOpenResult),
  write: (sessionId: string, data: string): Promise<ResultEnvelope<TerminalAck>> =>
    callCommand('terminal_write', { sessionId, data }, isAck),
  resize: (sessionId: string, cols: number, rows: number): Promise<ResultEnvelope<TerminalAck>> =>
    callCommand('terminal_resize', { sessionId, cols, rows }, isAck),
  close: (sessionId: string): Promise<ResultEnvelope<TerminalAck>> =>
    callCommand('terminal_close', { sessionId }, isAck),
  listenOutput: (sessionId: string, receive: (data: Uint8Array) => void): Promise<UnlistenFn> =>
    listen<unknown>('terminal_output', event => {
      const payload = event.payload;
      if (!isRecord(payload) || payload.sessionId !== sessionId || typeof payload.data !== 'string') return;
      const data = decodeBase64(payload.data);
      if (data) receive(data);
    }),
  listenExit: (sessionId: string, receive: (code: number | null) => void): Promise<UnlistenFn> =>
    listen<unknown>('terminal_exit', event => {
      const payload = event.payload;
      if (!isRecord(payload) || payload.sessionId !== sessionId) return;
      const code = payload.code;
      if (code !== null && !(typeof code === 'number' && Number.isSafeInteger(code) && code >= 0)) return;
      receive(code as number | null);
    }),
};
