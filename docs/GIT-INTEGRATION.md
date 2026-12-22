# FeatherPad Git 状态颜色与嵌入式终端

> 状态：已实现（2026-12-22）。  
> 范围：只读 Git 状态颜色 + 应用内嵌本地终端；不包含 Git 图形面板、暂存/提交/差异/历史/分支等应用内 Git 写操作。  
> 参考实现：Zed（系统 Git CLI 封装与只读安全参数、终端交互思路）、Lapce（轻量状态展示与终端集成取舍）。仅作架构参考，不复制代码；Zed 的 Git crate 标注 `GPL-3.0-or-later`，Lapce 为 `Apache-2.0`。

## 1. 已确认方案

1. **Git 只做状态颜色**：仅根据文件状态给资源管理器条目着色，不提供其他 Git 图形操作。
2. **颜色映射**（同一文件同时有暂存与未暂存修改时未暂存优先显示红色）：

| 状态 | 颜色 |
|---|---|
| 忽略文件/目录（`.gitignore`、`!!`） | 橙色 |
| 已跟踪文件未暂存修改/删除/类型变更 | 红色 |
| 已 `add` 但未提交的修改/新增/删除 | 蓝色 |
| 未跟踪的新文件 `??` | 绿色 |
| 冲突文件 `UU` 等 | 紫色 |

3. **其余 Git 操作交给终端**：应用内提供本地终端，用户直接在终端里运行 `git status`、`git add`、`git commit`、`git push` 等命令。
4. **不再提供**：信任询问、Git 源代码管理面板、暂存/提交/丢弃/分支/差异/历史命令及其测试。

## 2. 状态颜色实现

### Rust 后端
- `src-tauri/src/services/git.rs`
  - 只读执行 `git status --porcelain=v1 --untracked-files=all --ignored=matching --no-renames -z -- <授权根>`。
  - 解析已修改、已暂存、未跟踪、忽略文件/目录和冲突状态；路径经工作区授权根解析并映射为根内相对路径。
  - 所有 Git 调用使用固定参数、无 shell、隐藏控制台、超时和输出上限；始终关闭 `fsmonitor`、hooks、外部 diff、凭据助手和协议扩展，并移除 `GIT_ASKPASS`/`SSH_ASKPASS`。
  - 子目录工作区只返回已打开根范围内的条目；同一仓库多个根分别按根映射。
- `src-tauri/src/commands/git.rs`
  - 提供唯一 Git 命令 `git_status`。
  - 未检测到 Git、或配置的 Git 路径不可用时返回不可用状态，不影响编辑与终端。
- 设置项 `gitExecutable`：可选配置 `git.exe` 绝对路径；留空时从 PATH 和常见安装位置查找。

### 前端
- `src/shared/contracts/git.ts`、`src/bridge/git.ts`：状态快照类型与 IPC 校验。
- `src/features/vcs/status.ts`
  - 将状态解析为颜色分类；忽略目录下的子项通过祖先目录继承橙色。
  - 工作区根变化、窗口重新聚焦、打开/操作终端及终端打开期间每 3 秒刷新状态。
- `src/features/workspace/Explorer.tsx`
  - 文件树行输出 `data-git-color`，颜色作用于名称与图标；保留文字说明用于悬停与辅助技术。
  - 不新增 Git 侧栏或面板。

## 3. 嵌入式终端实现

- 前端依赖：`@xterm/xterm@6.0.0`、`@xterm/addon-fit@0.11.0`。
- Rust 依赖：`portable-pty@0.9.0`（Windows 使用 ConPTY）。
- `src-tauri/src/services/terminal.rs`
  - 管理 PTY 会话：启动本机 shell（优先 Windows PowerShell，回退 CMD）、读写输入输出、尺寸同步、终止进程。
  - 工作目录必须来自工作区根授权引用，不能从前端传入任意路径或可执行文件。
  - 会话绑定窗口标签；写入/调整/关闭只能由所属窗口操作；单次写入上限 64 KiB，行列有界。
  - 窗口销毁时自动关闭该窗口全部终端会话。
- `src-tauri/src/commands/terminal.rs`
  - `terminal_open`、`terminal_write`、`terminal_resize`、`terminal_close`。
  - 输出以 `terminal_output` 事件发送（Base64 字节块），退出以 `terminal_exit` 事件通知。
- `src/features/terminal/TerminalPanel.tsx`
  - 懒加载 xterm.js 终端面板，显示工作区名和 shell 名称；右上角提供单个 X 关闭按钮。
  - 主题跟随应用亮暗模式；面板尺寸变化通过 FitAddon 与后端 PTY 同步。
- 入口：活动栏终端按钮、菜单“视图 → 切换终端”、命令面板“切换终端”；未打开工作区时禁用。
- 面板固定位于文件树与编辑区下方、横跨资源管理器侧栏和编辑区的整个宽度（活动栏保持独立）；顶部提供拖拽分隔条，可上下拖动调整高度（也支持方向键/Home/End），最小 120px，最大高度保留编辑区空间；不支持宽度拖拽。
- 关闭面板或窗口时终止对应终端进程。

## 4. 安全边界与限制

- 终端是用户主动打开的本地 shell，打开后可执行任意用户命令，这是终端的预期能力；应用不会根据文件、仓库配置或文档内容自动执行命令。
- 终端会话不能由其他窗口写入或关闭；终端输出按窗口定向发送，只转发到对应 xterm 实例。
- Git 状态查询始终只读且禁用仓库可触发的外部程序；未安装 Git 时文件树不着色。
- 忽略目录不会递归展开扫描：Git 只返回忽略目录本身，子项展开后继承橙色。
- 终端输入输出不持久化，也不写入日志。
- Web 预览环境没有原生 PTY，仅通过测试 mock 验证界面与 IPC 调用；真实交互需在桌面应用验证。

## 5. 验证

- Rust 单元：状态解析、根范围过滤、忽略目录继承、颜色分类；终端参数校验与真实 PowerShell PTY 写入/输出/关闭测试。
- Rust 集成测试：`src-tauri/tests/git_status.rs` 使用真实临时 Git 仓库验证已修改、已暂存、未跟踪、忽略文件和忽略目录，以及子目录范围过滤。
- Web E2E：`tests/e2e/git-terminal.spec.ts` 验证颜色计算样式、忽略目录子项继承、终端打开/输入转发/关闭。
- 类型检查、ESLint、单元测试、`pnpm build:web` 与 `cargo check` 通过后仍需在打包后的桌面应用中手动验证终端交互。
