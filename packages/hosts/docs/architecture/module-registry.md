# 模块注册表

last-verified: 2027-01-01

下文的插件根目录为 `packages/hosts`。`server/` 对应 `packages/core/server/`，`ui/` 对应 `packages/ui/`。服务端与网页分别构建到 `packages/core/dist/`、`packages/ui/dist/`。监听器实现在 `packages/core/scripts/watch-worker.mjs`，插件保留同名薄入口。

增改模块时，请结合[全栈开发约束](../DEVELOPMENT-STANDARDS.md)检查依赖方向、双侧栏消费者和必补测试。

文件数沿用 `fd72afe` 的统计。`server/`、`ui/`、`hooks/`、`scripts/` 共 93 个受版本控制文件，另计 `claude-code/` 的 2 个入口脚本和 14 个侧栏文件。清单和 Hook 注册配置不计入脚本数。入口与领域分开统计，目录位置不决定依赖方向。

多宿主边界见[多宿主注册制架构](../MULTI-HOST-ARCHITECTURE.md)。`b881e56` 的领域组另含纯类型入口 `server/host-types.ts`，下表基线文件数不含此项。

下表约束跨组源码引用，包括类型和重导出。只允许所列方向，禁止列强调容易误用的边界。组内可以复用，不能引入运行时依赖环。测试名相对 `tests/`，均以 `.test.ts` 结尾。

| 模块 / 状态 / 文件数 | 职责与公共入口 | 允许依赖 | 禁止依赖 | 契约测试 | last-verified |
| --- | --- | --- | --- | --- | --- |
| MCP 入口 · 在用 · 3 | `server/index.ts` 注册 stdio 工具、快照和 MCP App 资源，`project-root.ts` 解析会话工作树所属项目，`orchestrator.ts` 检查宿主归属并处理接手 | 领域、存储、GitHub、Workers，读取构建后的 HTML | UI 源码、Hook 与脚本实现 | `entry-guard`、`task-source`、`claude-code` | 2026-12-30 |
| 领域 · 在用 · 6 | `server/types.ts`、`schemas.ts`、`task-status.ts`、`question-answers.ts` 定义类型、校验、状态和答复归一化。`task-label.ts` 生成任务标签与 Issue 目录 ID，`data-dir.ts` 定义数据目录、宿主、配置文件名与原生提供方 | 无跨组依赖 | 存储、编排、UI，浏览器入口禁止 Node 运行时依赖 | `project-status`、`handoff-schema`、`inbox-actions`、`claude-code` | 2026-12-30 |
| 存储 · 在用 · 2 | `server/storage.ts` 的 `WorkstreamStore` 管理配置、任务源、运行记录与 Inbox，`server/state-lock.ts` 的 `withStateLock` 串行化跨进程的项目状态读改写 | 领域、`workers/worker-owner.ts` 的 `reconcileWorkers`、`workers/worktree-cleanup.ts` 的 `pidMayBeAlive` | 其他 Workers 入口、GitHub、MCP 入口、UI | `project-scope`、`task-source`、`worker-lifetime`、`claude-code` | 2026-12-31 |
| GitHub · 在用 · 4 | `server/github/` 的 `GitHubProjectSync`、`remote-url.ts`、`pr-approval.ts` 处理同步、远端解析与审批，UI 和 MCP 共用 `mergeAction` 判定。`server/renumber.ts` 在同步后按 Issue 编号迁移任务及结构化引用 | 领域、存储的类型、`legacyStatusPending` 和 `withStateLock`，迁移仅复用 Workers 的 `worktree-release.ts` 中的 `lockWorktree`，审批入口仅依赖领域 | 其他 Workers 入口、MCP 入口、UI，审批入口禁止进程与磁盘访问 | `github-project-list`、`project-status`、`merge-safety`、`inbox-actions`、`task-source` | 2026-12-30 |
| Workers · 在用 · 15 | `server/workers/` 的 `WorkerRunner`、`WorkerCliAdapter`、`detectWorkspaceCapabilities`、`parseWorkerTranscript`、`runMergeAndVerifyPipeline`、`cleanupMergedHead` 负责执行与交付，`WorkerRunner.releaseAbandonedWorktrees` 由 MCP 入口定时调用，回收已结束任务的失败或取消 Worker 目录。Claude Code 用 `HostedWorkerRunner`，经 `launchd.ts` 和 `worker-relay.ts` 处理 macOS 启动与回退，由独立进程 `worker-host.ts` 运行 Worker，`worker-owner.ts` 约定归属 | 领域、注入的存储和 GitHub 接口类型、GitHub 远端解析器，独立进程入口 `worker-host.ts` 动态载入存储 | MCP 入口、UI、直接构造同步客户端 | `cli-adapters`、`adaptive-delivery`、`phase3-pipeline`、`merge-safety`、`worktree-release`、`worker-steer`、`claude-code`、`worker-lifetime` | 2026-12-30 |
| UI · 在用 · 56 | `ui/index.html` → `main.tsx` → `App.tsx`，侧栏和 MCP App 桥接。`ui/utils/`、`ui/types.ts` 和 `ui/i18n/translate.ts` 不含 React，两个侧栏共用 | 下列纯入口和宿主类型，其他操作走 MCP | Node、存储、同步客户端、Runner、宿主文件系统 | `ui-sidebar`、`inbox-actions`、`settings-browser`、`session-conversation` | 2026-12-30 |
| Hooks · 在用 · 4 | `hooks.json` 调用 `hooks/` 的 track-workspace、pre-tool-use、stop-check，共用 plugin-data 定位数据 | 通过编译后的 `dist/server/data-dir.js` 获取宿主配置与路径检查，使用 stdin/stdout 和磁盘协议 | 直接载入 MCP 入口、UI 或调用其他常驻进程 | `core`、`delegation-mode`、`project-scope` | 2026-12-28 |
| Codex Desktop 适配 · 在用 · 2 | `codex/.agents/plugins/marketplace.json` 指向 `codex/harness-workstream/`，其中 `mcp/server.mjs` 启动服务，`hooks/adapter.mjs` 转译事件 | 包内 `runtime/dist/server/index.js` 与 `runtime/hooks/` | 其他宿主代码和类型、仓库外部依赖 | `codex-package`、`governance-gates` | 2026-12-31 |
| Grok Bot 适配 · 在用 · 1 | `grok-bot/plugin.json` 指向 `mcp/server.mjs` 和 Bot Skill，桌面 stdio 默认隐藏界面工具 | 包内 `runtime/dist/server/index.js` | 其他宿主代码和类型、依赖启动工作目录 | `grok-bot-package`、`grok-bot-host`、`governance-gates` | 2026-12-31 |
| 独立包构建 · 在用 · 3 | `pnpm build:codex` 和 `pnpm build:grok-bot` 分别调用 `scripts/build-codex-package.mjs`、`scripts/build-grok-bot-package.mjs`，共用 `scripts/lib/stage-runtime.mjs` 生成不入库的 `runtime/` | 编译产物、watcher、服务端生产依赖、仅 Codex 的共享 Hook | UI 和开发依赖、指向仓库的符号链接 | `codex-package`、`grok-bot-package` | 2026-12-31 |
| Claude Code 适配 · 在用 · 2 | `claude-code/hook.mjs` 转换 Hook 载荷，`claude-code/mcp-server.mjs` 启动 MCP 服务，由 `.claude-plugin/plugin.json` 和 `claude-code/hooks.json` 引用 | 以子进程运行 `hooks/` 脚本，载入构建后的 `dist/server/index.js` 和 `dist/server/project-root.js` | 复制 Hook 或服务端规则，被 server、UI、hooks 引用 | `claude-code` | 2026-12-29 |
| Claude Code 侧栏 · 在用 · 14 | `claude-code/sidebar/register.ts` 由 `claude-code/hooks.json` 的 `modules` 引用，Claude Code 直接载入 TypeScript。`sidebar.ts` 管状态和操作，`icons.ts` 存图标，`kit.ts` 和 `draw.ts` 提供控件与布局 | `ui/utils/`、`ui/types.ts`、`ui/i18n/translate.ts`、下列纯入口，其他操作走 MCP | 运行时禁止 npm 包、React、Node、原生计时器和 `ui/components/`，`register.ts` 以外的文件禁止使用 `$` | `claude-sidebar` | 2026-12-30 |
| Scripts · 在用 · 3 | `scripts/watch-worker.mjs` 观察单人或波次，`scripts/doctor.mjs` 诊断环境，`scripts/cleanup-worktrees.mjs` 预览和清理工作树与历史引用 | 无跨组导入，通过 CLI 和运行文件交互 | 依赖服务启动、导入 UI 或 Hook 实现 | `core`、`phase1-diet` 覆盖 watcher，`cleanup-worktrees` 覆盖清理脚本，doctor 缺专测 | 2026-12-28 |

## 边界与已知偏差

- MCP 入口与领域使用 Zod 4。工具对象通过 `toolObject` 声明已知字段，保留运行时忽略多余字段的行为。角色覆盖按需提交，只有更新时可用 `null` 清除单个角色。`entry-guard` 经 stdio 验证工具清单、参数报错与配置写入，`handoff-schema` 独立验证 Worker 严格输出契约。
- `WorkstreamStore.listAllWorkers()` 对当前任务源中运行的 Worker 调用 `reconcileWorkers`。确认外部 Worker 异常退出后，该函数通过存储接口写回 `interrupted` 并追加事件。反向的 `worker-owner.ts` → `WorkstreamStore` 仅为类型引用，不构成运行时循环。watcher 只观察，不负责恢复写入。
- 双侧栏通过 `ui/utils/agent-groups.ts` 的 `getWaveState` 和 `waveLabel` 按执行区间重叠链显示批次。恢复后的区间从 `turnStartedAt` 起算，按任务去重时优先保留运行中和未复核失败锚点。合并入口和 `runMergeAndVerifyPipeline` 消费 `GitHubProjectSync.mergePullRequest` 返回的全部关联任务 ID。已关闭 Issue 仅在标准进行中或待审核列且有可写 Done 列时自动纠正，排除 `NOT_PLANNED`。自动完成通过 `githubAutoDone` 区分合并与关闭来源，写入和重试前重新读取卡片及列选项，保留用户改列。回归见 `wave-grouping`、`ui-sidebar`、`claude-sidebar`（2026-12-31）。
- 两个侧栏可在运行时引用的服务端纯入口限于 `server/task-status.ts`、`server/task-label.ts`、`server/question-answers.ts`、`server/types.ts`（`hasWorkerResult`、`unexpectedInterruption`）和 `server/github/pr-approval.ts`。传递依赖也须保持纯净。`ui/types.ts`、`server/types.ts` 和 `server/data-dir.ts` 从 `server/host-types.ts` 导入 `OrchestratorHost` 类型。侧栏源码依赖图应避开 `server/data-dir.ts` 与 `ui/i18n/index.ts`，包括类型引用，详见 `governance-gates` 的翻译入口检查。[ADR 001](adr/001-shared-status-boundary.md) 记录状态边界。Workers 使用的 `remote-url.ts` 会读取 SSH 配置，不能复用于浏览器。
- 快照类型在两端分别维护。变更 `server/types.ts` 时通过 `snapshot-contract` 检查服务端快照对 `ui/types.ts` 的单向兼容及旧数据回退。Hooks 独立读写文件，watcher 独立读取运行记录，变更任务源、配置或元数据布局时，需核对隐藏任务源和损坏文件处理。UI 产物加载、文件协议和跨进程调用另行核对，不计作源码导入。
- Workers 组另有 `skill-routing.ts`（发现、选取与脱敏）和 `skill-approvals.ts`（共享前的用户批准，2026-12-29 新增），契约测试为 `skill-routing`。批准记录只经仅限侧栏的工具读写，MCP 入口不得把待批准的卡片放进模型可见的结果。
- 增删或移动模块时同步列明消费者、迁移方式、回归测试与清理结果。保持 `dist/server/index.js` 和 `dist/ui/index.html` 入口稳定。
