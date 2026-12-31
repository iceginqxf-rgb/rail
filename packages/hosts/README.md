# harness-workstream

last-verified: 2026-12-29

Antigravity 与 Claude Code 插件：**主会话作为 Orchestrator（指挥者）+ 右侧边栏作为 Workstream 控制台**，默认使用本地原生任务，也可绑定 **GitHub Projects v2 增量自动同步**（无需 Rail），并支持调度本机多种 **Coding Agent CLI**（Codex、Droid、Pi、Claude Code 及原生 Antigravity 子代理）形成完整闭环。

## 核心特性

1. **Orchestrator 只指挥不下场**
   - 借助 Antigravity `PreToolUse` Hook 与 `/workstream` Skill，主会话专注于拆解目标、创建任务、编写 `plan.md`、派发 Worker、审核结构化 Handoff、向人提出决策问题。
2. **右侧边栏 MCP App（6 个内置面板入口）**
   - **Tasks、Agents、Inbox** 常驻。Tasks 显示父子任务、状态和计划。列表和看板都可以筛选状态，状态由工作流更新，也会同步在 GitHub Projects 上移动卡片的结果。Agents 展示 Worker 活动、会话和交接；Inbox 收集决策与文档审阅请求。与任务关联的待答问题或等待输入的 Worker 会让任务进入派生分组 `Waiting`。
   - 通过标签栏菜单打开 **PRs、Files、Settings**，分别查看拉取请求、浏览文件和调整设置。Worker 会话单独开页。线程更新和账本仍由后端记录，侧栏没有 ThreadsTab。
   - **Settings** 可切换已知项目、配置任务源与看板绑定。编排模式、默认 CLI / 模型 / 思考强度和角色覆盖保存在项目的 `.workstream/profiles.json`，语言 `uiLanguage` 全局生效。目录、worktree 和交接路径由后端管理。
3. **任务源严格隔离与 GitHub Projects v2 增量自动同步**
   - 新项目默认 `taskSource = native`：任务只存本地，零 GitHub Issue / Project 同步；PR 关联与合并照常可用。
   - 绑定看板后切换为 `github_project`。任务与 Worker 列表、派发 / 续跑 / 审查只作用于当前任务源；另一侧数据原样保留（解绑后再绑定即恢复），原生任务永远不会被推送为 Issue。
   - 有任何 `running` / `pending` Worker 时禁止绑定或解绑（服务端拒绝，界面按钮禁用）。
   - 旧项目没有 `taskSource` 字段时：已启用 `githubProject` 的按 `github_project` 处理，任务与 Worker 归属不变。
   - 本地 `.workstream/` 提供毫秒级文件状态机；任务源为 `github_project` 时通过本机 `gh` CLI 与 GitHub Issues + Projects v2 双向增量同步：
     - 七个标准状态为 `backlog`、`todo`、`in_progress`、`in_review`、`staging`、`done`、`canceled`。自定义列按项目和选项 ID 编码为 `gh:<project>:<option>`，保留重名列。未设置的 `gh:<project>:` 及看板缺失但仍有任务的列只读。
     - 原生 Fishbone 子 Issue 关联（`addSubIssue` GraphQL mutation）
     - 增量单飞（single-flight）推送：仅同步新增/漂移任务，跳过未变化的历史任务
     - `open_workstream` 命中已绑定项目时自动触发后台同步（默认 60s 节流）
     - 瞬态网络错误指数退避重试（最多 2 次），并将 `lastError` / `lastErrorCode` / `lastErrorDetail` 持久化到 `state.githubProject`
     - 每次命令动态绑定 `GH_TOKEN`，绝不篡改全局 `gh auth switch`
4. **多 CLI Worker 闭环（节省主模型额度）**
   - 内置适配器：`codex`、`droid`、`pi`、`claude`、`antigravity`
   - 有 Git 提交时后端为 Worker 创建隔离 worktree。默认内联 `plan.md`，可传 `includePlan=false`。Pi 启动和恢复均使用 `pi --mode json`。任务结束后，失败或取消的 Worker 目录会自动清理，分支和提交保留，续跑时自动恢复目录。有未提交改动的目录不会清理。
   - 每次派发或恢复外部 CLI 后，主会话立即启动单人或整波 watcher，收到后台任务通知后核对 Handoff 与日志。正常退出却缺少有效交接时，检查 `worker_exited_without_handoff`，优先续跑原会话。
   - Stop 在 `continuationActive=false` 时兜底提醒未审失败或完成。侧栏轮询只刷新状态，手动 Report 可回报结果。`autoNotifyOrchestrator` 作为兼容字段保存，不能关闭 watcher。Inbox 的问题保存在 `.workstream/pending-questions.json`。
   - 合并、验证和用户验收分别留证。`done` 只是任务状态，发布需另行确认。

## 快速开始

### 环境要求

- Node.js >= 20（推荐 v22）
- `pnpm`
- GitHub CLI `gh`（如需 GitHub Projects v2 同步，请确保已包含 `repo` 与 `project` scopes）
- 按需安装任意本机 Coding Agent CLI：`codex`、`droid`、`pi`、`claude`（均未安装时可回退 `antigravity` 原生子代理）

### 构建与测试

从 Rail 仓库根目录运行以下命令。后面的宿主安装和调试步骤均在 `packages/hosts` 下执行。Antigravity 和 Claude Code 原地加载，依赖同一工作区内的 `packages/core` 和 `packages/ui`。

```bash
pnpm install --frozen-lockfile
pnpm typecheck:workstream
pnpm build:workstream
pnpm test:workstream
cd packages/hosts
```

### 安装到 Antigravity

将插件目录软链接到全局插件目录（或在仓库内完成 `pnpm build` 后重启/刷新插件列表）：

```bash
ln -s "$(pwd)" ~/.gemini/config/plugins/harness-workstream
```

安装后即可在 Antigravity 中：
- 使用 `/workstream` 启动 Orchestrator 工作流
- 在右侧边栏 **插件 > Workstream** 打开控制台

### 安装到 Claude Code

Claude 原生侧栏只能加载插件目录内的文件。`pnpm build:workstream` 会把侧栏入口及其相对依赖原样放到 `packages/hosts/claude-code/dist/`。先完成上面的构建，再在插件目录执行。本地目录会原地加载，以后更新代码只需重新构建并新开会话：

```bash
claude plugin marketplace add "$(pwd)"
claude plugin install harness-workstream@harness-workstream
```

终端和 Claude 桌面版的 Code 标签页共用这份安装。新开一个本地会话，用 `/harness-workstream:workstream` 启动。直接从 GitHub 安装暂不可用，因为 `dist/` 不入库。

侧栏由 Claude Code 自己的组件绘制，桌面版、终端和 VS Code 用的是同一份。启动 Workstream 后它会在右侧打开。也可以输入 `/workstream-sidebar`，或点输入框上方那行的“打开侧栏”。这些都不占用对话。

- 在桌面版滚动侧栏时，标签栏随页面滚走，停下约 120 毫秒后出现在可见区域顶部。搜索和筛选仍留在页面里。
- 收件箱回答和 Report 会作为消息发回主会话。没送达时答案留在侧栏里，可以点“立即发送”。
- 设置里默认用 Claude 子代理，也可以选 Codex、Droid、Pi 和 Antigravity CLI。
- 关掉侧栏不影响 Worker 和 watcher。
- Claude Code 不允许插件在菜单里加入口，窗格的标题和图标也由 Claude 决定。
- 按 Claude Code 2.1.358 的接口编写，更旧的版本可能不显示。WSL 和 SSH 会话不显示侧栏。

Antigravity 继续使用网页侧栏。

两端共用项目里的 `.workstream/`，可以在一端做到一半，换到另一端接着做：

- 任务、计划、智能体、收件箱、文档和看板绑定只有一份。默认 CLI、模型、编排模式和语言各端各设。
- 同一时间只有一端负责编排。另一端的侧栏会显示当前是谁在编排，点“在这里接手”即可接过来。
- 默认用本端自己的子代理。在 Claude Code 里还可以调用 Antigravity CLI（`agy`），在 Antigravity 里可以调用 Claude Code CLI。
- 私有模式自己管理任务，编号依次递增，仍可关联 PR。GitHub 模式下每个任务都是一个 issue，`TASK-188` 就是 issue #188。

Claude Code 里同一项目的任何会话看到的都是同一份数据，不同项目互不影响。在会话 worktree 里也使用主检出目录的数据。只有界面语言是全局的。Worker 也不依赖会话：关掉会话或退出 Claude Code 后照常运行、重试和交接，在任何会话里都能停止或续跑。重启电脑会中断它。

两端的完整差异见[架构说明](./docs/ARCHITECTURE.md#7-hosts)。

## 文档

- [AGENTS.md](./AGENTS.md) — 工程规范、目录地图与硬性约束
- [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md) — 状态机、GitHub Projects v2 双写协议、多 CLI Runner 与消息闭环架构设计
- [工程流程与完成证据](./docs/workflow-profile.md) · [模块注册表](./docs/architecture/module-registry.md) · [共享状态边界](./docs/architecture/adr/001-shared-status-boundary.md)
