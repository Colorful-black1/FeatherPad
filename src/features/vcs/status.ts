import type { FileRef, ResultEnvelope } from '../../shared/contracts/files';
import type { GitStatusColor, GitStatusEntry, GitStatusSnapshot } from '../../shared/contracts/git';
import { gitBridge, type GitBridge } from '../../bridge/git';

export interface GitRootMeta {
  grant: FileRef;
  displayName: string;
}

export interface GitStatusState {
  colors: ReadonlyMap<string, GitStatusColor>;
  available: boolean | null;
}

export function gitStatusKey(rootId: string, path: string): string {
  return `${rootId}\0${path}`;
}

export function gitColorForEntry(entry: GitStatusEntry): GitStatusColor | null {
  if (entry.ignored) return 'ignored';
  if (entry.conflicted) return 'conflict';
  if (entry.worktree === 'untracked') return 'untracked';
  if (entry.worktree !== 'unmodified') return 'unstaged';
  if (entry.index !== 'unmodified') return 'staged';
  return null;
}

export function gitColorForPath(
  colors: ReadonlyMap<string, GitStatusColor>,
  rootId: string,
  path: string,
): GitStatusColor | null {
  const direct = colors.get(gitStatusKey(rootId, path));
  if (direct) return direct;
  let index = path.lastIndexOf('/');
  while (index > 0) {
    const ancestor = path.slice(0, index);
    if (colors.get(gitStatusKey(rootId, ancestor)) === 'ignored') return 'ignored';
    index = path.lastIndexOf('/', index - 1);
  }
  return null;
}

export const gitColorLabels: Record<GitStatusColor, string> = {
  ignored: '已忽略',
  unstaged: '未暂存修改',
  staged: '已暂存，未提交',
  untracked: '未跟踪的新文件',
  conflict: '存在冲突',
};

const initial: GitStatusState = { colors: new Map(), available: null };

export class GitStatusStore {
  private readonly listeners = new Set<() => void>();
  private state: GitStatusState = initial;
  private roots: readonly GitRootMeta[] = [];
  private rootsSignature = '';
  private generation = 0;

  constructor(private readonly bridge: GitBridge = gitBridge) {}

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  readonly getSnapshot = () => this.state;

  private publish(patch: Partial<GitStatusState>) {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach(listener => listener());
  }

  async syncRoots(roots: readonly GitRootMeta[]): Promise<void> {
    const signature = roots.map(root =>
      `${root.grant.grantId}\u0000${root.grant.relativePath}\u0000${root.displayName}`).join('\u0001');
    if (signature === this.rootsSignature) return;
    this.rootsSignature = signature;
    this.roots = roots.map(root => ({ ...root, grant: { ...root.grant } }));
    this.generation++;
    this.publish({ colors: new Map(), available: this.roots.length === 0 ? null : this.state.available });
    if (this.roots.length === 0) return;
    await this.refresh();
  }

  async refresh(): Promise<void> {
    if (this.roots.length === 0) return;
    const generation = ++this.generation;
    const result: ResultEnvelope<GitStatusSnapshot> = await this.bridge.status(this.roots.map(root => root.grant));
    if (generation !== this.generation) return;
    if (!result.ok || !result.value.available) {
      this.publish({ colors: new Map(), available: false });
      return;
    }
    const colors = new Map<string, GitStatusColor>();
    for (const entry of result.value.entries) {
      const color = gitColorForEntry(entry);
      if (color) colors.set(gitStatusKey(entry.rootId, entry.path), color);
    }
    this.publish({ colors, available: true });
  }
}
