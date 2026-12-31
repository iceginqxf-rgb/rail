# 全栈开发约束与宿主、Worker 注册指南

last-verified: 2026-12-31

本指南供开发者和 AI 编码代理共同使用。以 `main@3474160` 为核验基线，第五章单列后续的「PR #247 落地契约」。改动前先确定数据归属和受影响的消费者，接入时按第二至五章补测试，提交时复制第六章并填写证据。

## 一、整体架构与安全红线

### 先确定谁拥有数据

同一项目的四个宿主共用一份 `.workstream/`，由 `server/storage.ts` 的 `WorkstreamStore` 管理。以磁盘记录为单一事实源，侧栏快照、对话和检索结果只作视图。

| 归属 | 读写位置与内容 | 必查场景 |
| --- | --- | --- |
| 项目共享 | `.workstream/` 下的 `state.json`、任务与 `plan.md`、产物、Issue 和 PR 关联、Worker 记录、Inbox | 换宿主接手后能继续读原记录。`native` 与 `github_project` 两个任务源切换时保留数据，普通查询和派工只用当前源 |
| 宿主与项目独立 | 项目内由 `profilesFile` 指定的文件保存委托模式、默认 CLI、模型、推理档位和角色覆盖 | 在一个宿主改设置，另一宿主及其他仓库的设置保持原值 |
| 全局模板 | 各宿主插件数据目录的 `profiles.json` 提供界面语言与初始模板，已知项目列表也归全局管理 | 新项目能取初值，已有项目的覆盖值保留。忽略旧 `worker-profiles.json`，不假设宿主共用全局目录 |

### 评审时逐项检查

- [ ] `antigravity`、`claude-code`、`codex`、`grok-bot` 互不导入实现或类型。共享模块不能反向导入宿主，禁止按宿主 ID 硬编码 `if/else` 或 `switch`。差异集中在注册表和薄入口，依赖方向对照[模块注册表](architecture/module-registry.md)。
- [ ] 仓库根禁止新增 `.mcp.json` 或 `hooks/hooks.json`，防止其他宿主在普通会话自动加载。安装配置留在对应宿主入口。
- [ ] 设置页只让用户选择项目和业务配置。工作树、共享目录、交接校验文件路径均由后端管理，禁止要求用户填写。
- [ ] 每个项目同时只有一个总指挥。遵循[多宿主设计](MULTI-HOST-ARCHITECTURE.md)，优先用显式接手、单仓选择解决归属问题。不要为假设的毫秒级争抢叠加防御。越权、审批重放、数据丢失必须阻断并补复现用例。
- [ ] 多账号操作禁止 `gh auth switch`。每次调用 `gh` 按仓库所有者取令牌，失败再回退到当前账号。仅向该命令传入 `GH_TOKEN`，不得全局导出或记录令牌。本仓示例用只读命令核对目标仓库。

```bash
GH_TOKEN=$(gh auth token -u iceginqxf-rgb 2>/dev/null || gh auth token) GODEBUG=http2client=0 gh repo view --json nameWithOwner
```

### 清单硬门禁

以 `package.json` 为准，`plugin.json`、`.claude-plugin/plugin.json`、`codex/harness-workstream/plugin.json`、`grok-bot/plugin.json` 的 `name` 和 `version` 必须与之相同。同步核对 `server/index.ts` 的 MCP 服务端版本，MCP App 客户端独立版本不随之联动。根 `plugin.json` 顶层仅允许 [AGENTS.md](../AGENTS.md) 列出的键。

运行 `pnpm typecheck` 和 `node --import tsx --test tests/governance-gates.test.ts`。后者检查五份清单、根配置、宿主分支、跨宿主导入和原生侧栏依赖图。任一失败都要修正，完整交付门禁见第六章。

## 二、新宿主注册指南

宿主决定由谁编排、从哪里选仓、如何展示和唤醒。只增加执行任务的 CLI 时直接看第三章。

### 1. 在注册表声明九项能力

在无依赖的 `server/host-types.ts` 中为 `HOST_REGISTRY` 新增一项，满足 `HostCapabilityDescriptor`。确认 `isRegisteredHost`、`getHostDescriptor`、`listRegisteredHosts` 都能识别它，并保留未标记旧入口回退到 Antigravity 的行为。

| 字段 | 填写规则 | 接入检查 |
| --- | --- | --- |
| `id` | 唯一稳定的宿主标识，与注册键一致 | 旧记录仍可解析，未知值不能冒充已注册项 |
| `displayName` | 面向用户的名称 | 设置、接手提示与会话来源一致 |
| `brand` | 独立的品牌图标键 | 没有原生 Worker 时仍能正确显示宿主 |
| `profilesFile` | 项目内唯一文件名，新宿主用 `profiles.<host>.json` | 保留 Antigravity 的 `profiles.json` 及其他三端的 `profiles.claude-code.json`、`profiles.codex.json`、`profiles.grok-bot.json` |
| `nativeProvider` | 原生子代理提供方，无则为 `null` | 核对原生分流及外部 CLI 回退，Codex Desktop 与 Grok Bot 均为 `null` |
| `workspaceMode` | `host-bound` 或 `picker` | 验证项目来源、未绑定和异仓请求 |
| `uiTier` | `shared-web` 或 `native-shell` | 验证实际资源注册和无界面时的对话路径 |
| `wakeupMode` | `run_command`、`bash`、`wait` 或 `page` | 用真实入口验证派工及恢复后都能通知总指挥复核 |
| `installEntry` | 相对仓库根的安装清单路径 | 文件可读，名称和版本通过第一章门禁 |

### 2. 接通入口、项目和界面

1. 在独立目录放置清单、MCP、适用的 Hook 和 Skill。加载共享代码前设置 `WORKSTREAM_HOST`。服务端从 `server/data-dir.ts` 读取 `HOST_DESCRIPTOR`、`DATA_DIR`、`PROFILES_FILE` 和 `NATIVE_PROVIDER`，Hook 经 `hooks/plugin-data.mjs` 复用编译后的配置。不要在入口另拼项目配置文件名。
2. `host-bound` 使用宿主窗口或会话提供的项目。Codex Desktop 打开时显式传真实仓库绝对路径，禁止把插件启动目录当作项目。`picker` 经 `server/picker.ts` 的 `ProjectPicker` 单仓绑定，未绑定不能派工。首次 `open_workstream` 可建立绑定，之后换仓用 `select_project`，断开用 `disconnect_project`。选仓不转移编排权。
3. 在 `server/orchestrator.ts` 按 `evaluatePickerLock` 检查阶段锁。仅当所选目录有效、当前宿主拥有编排权、全项目有在途或待审 Worker 时，禁止切换和断开。必须传 `listAllWorkers()` 覆盖两个任务源，不能用当前源列表或截断快照。在途指 `running` 或 `pending`，待审指 `hasWorkerResult(w)` 且未归档、未确认。用隐藏源阻塞换仓，再复核最后一项验证解锁。目录失效或他端接手也应解除限制。
4. 网页复用 `ui/bridge/types.ts` 的 `UiHostBridge`。用 `callTool` 区分工具报错与传输失败，用 `sendToOrchestrator` 核实消息送达，用 `openFile` 区分打开、已复制和需手动复制，用 `theme.read()` 和 `theme.subscribe` 读取并跟踪主题。原生壳只复用纯展示逻辑和 MCP 工具。纯对话入口须能独立完成选仓、查询、派工与复核。

### 3. 验证独立分发

- [ ] 参照 `codex/harness-workstream/` 和 `grok-bot/`，用 `scripts/lib/stage-runtime.mjs` 的 `stageRuntime` 复制编译后的服务、单文件 UI、`scripts/watch-worker.mjs` 和所需 Hook。递归解析生产依赖，解引用 pnpm 链接，保留不同版本，验收整个包零符号链接。入口只从包内 `runtime/` 加载共享实现，生成目录不入库。
- [ ] 连接器 JSON 仅写本机绝对路径和启动必需参数，不嵌入令牌、密钥或完整环境。将包复制到 `/tmp` 下的独立临时目录，使用临时 `HOME`、`PATH=/usr/bin:/bin` 和无关工作目录，离线启动 MCP，验证工具列表、项目读写及适用的 Hook、监听器。再设置 `WORKSTREAM_WORKER_ID`，确认入口提前退出且 Hook 无副作用。
- [ ] 必补 `tests/governance-gates.test.ts` 的宿主和清单预期，以及 `tests/snapshot-contract.test.ts` 的快照兼容、绑定、任务源、配置隔离和界面资源断言。独立包冒烟参照 `tests/codex-package.test.ts`、`tests/grok-bot-package.test.ts`。

## 三、新 Worker CLI 框架注册指南

### 1. 建立类型与探测契约

在 `server/types.ts` 和 `ui/types.ts` 同步扩展 `WorkerProvider`，在 `server/schemas.ts` 更新 `WorkerProviderSchema`。在 `server/workers/adapters.ts` 按 `server/workers/types.ts` 的 `WorkerCliAdapter` 实现适配器，登记到 `CLI_ADAPTERS`。`WORKER_ADAPTERS` 按 `NATIVE_PROVIDER` 覆盖原生实现，保留外部适配器供跨宿主恢复。

| 接口 | 实现与验收要点 |
| --- | --- |
| 静态能力 | 填写 `provider`、`label`、`binary`、`suggestedModels`、`supportsResume`、`supportsOutputSchema`，必要时用 `notes` 说明限制。声明与命令实际能力一致 |
| `detect()` | 返回 `DetectedCliInfo`。区分安装可用性、路径、版本和登录状态。登记 `authProbes`，认证结果仅用 `authenticated`、`unauthenticated`、`unknown`。探测超时或不可判定时保留未知状态，提示登录命令，不输出凭据。支持一键安装时登记 `CLI_INSTALL_SPECS` 白名单 |
| `buildStartCommand` | 用 `WorkerStartParams` 生成 `WorkerCommandSpec`。分开传 `command`、`args`、`cwd`，按需提供 `env`、`stdinPrompt`。在分配的工作目录启动，按能力传交接校验和输出路径 |
| `buildResumeCommand` | 用原 `sessionId` 和新消息继续。Claude 用 `--resume`，Pi 用 `--session` 且启动、恢复均用 `--mode json`，Codex 用 `exec resume`。缺会话时明确处理重新启动，禁止伪报已恢复 |
| `parseEventLine` | 按行提取 `ParsedCliEvent` 中的会话 ID、活动、文本、错误及 `candidateHandoffJson`。验证噪声行、坏 JSON、迟到的会话 ID 和错误退出 |

优先读取 CLI 的 `modelOptions`，缺失时用 `suggestedModels`。按模型的 `supportedReasoningEfforts` 与 `defaultReasoningEffort` 校验推理档位，切换提供方时不要沿用其他 CLI 的模型。新增可选参数须覆盖保存、读取、启动、恢复和缺省兼容。Codex CLI 的 `serviceTier` 可选 `fast`、`ultrafast` 或 `flex`。派工参数优先于所选角色或默认配置，会话输入框选定的速度档位随下一条消息生效。`send_worker_message` 和 `app_send_worker_message` 省略 `serviceTier` 时沿用 Worker 记录，传入新档位时更新记录，传入 `null` 时清除覆盖。未设置时省略 `service_tier` 参数，由 Codex 读取本机配置。

### 2. 验证生命周期与交接

- [ ] 已有记录只用 `isNativeWorker(meta)`，探测结果用 `cli.native`。禁止按提供方名称判断原生身份。同一提供方可以在另一宿主中作为外部 CLI 运行。治理测试也会匹配与宿主同名的字符串比较，按能力或提供方映射表分派，禁止放宽测试白名单。
- [ ] 复用 `HostedWorkerRunner`、`server/workers/worker-host.ts` 和 `server/workers/runner.ts` 的 `WorkerRunner`。启动子进程注入 `WORKSTREAM_WORKER_ID`，让 MCP、Hook 与原生侧栏入口跳过递归加载。每次外部启动或恢复后挂单人或同波监听，按 Worker ID 复核。
- [ ] 为探测和等待退出设置超时。中断后等旧进程和输出流关闭，再替换交接文件。通过 `server/workers/worker-owner.ts` 的 `releaseWorker` 协调原持有者退出，超时拒绝并发接管。用 `reconcileWorkers` 核对持有者、PID 和最新记录，确认意外退出后标为 `interrupted` 并清理失效标记。验证宿主退出而 CLI 仍存活时不会重复启动或误杀复用 PID 的进程。
- [ ] 用 `HANDOFF_JSON_SCHEMA` 约束支持结构化输出的 CLI。所有候选交接都要经过 Zod 的 `HandoffSubmissionSchema`，由 `HandoffPayloadSchema` 校验具体实现、未完成项、命令与退出码、发现和摘要。进程退出码为零不能替代有效交接。遇到 `worker_exited_without_handoff` 优先恢复原会话。
- [ ] 两端设置页均验证默认配置和 `roleOverrides` 的 `implementation`、`review`、`research`、`verification` 角色，清除覆盖后回退到默认值。更新品牌图标及缺失、未登录、可用状态。
- [ ] 必补 `tests/cli-adapters.test.ts` 的探测、参数和事件解析单测，按变更补 `tests/worker-model.test.ts`、`tests/worker-steer.test.ts`、`tests/worker-lifetime.test.ts` 和 `tests/handoff-schema.test.ts`，并运行治理门禁。

## 四、前端设计语言与双侧栏规范

### 六个固定面板

| 面板 | 职责 | 入口 |
| --- | --- | --- |
| Tasks | 任务列表、看板、筛选和计划 | 常驻 |
| Agents | Worker 进度、历史和会话入口 | 常驻 |
| Inbox | 用户决策、审批和文档复核 | 常驻 |
| PRs | 查看关联 PR 与获准的交付动作 | 标签菜单 |
| Files | 浏览共享产物、打开文件 | 标签菜单 |
| Settings | 语言、项目、任务源、GitHub 绑定及 Worker 偏好 | 标签菜单 |

Worker 会话按需打开动态标签。线程和进度账本留在后端。两端任务状态只读，列表和看板仅展示、筛选，禁止拖动或菜单改状态。状态写入只经工作流和 GitHub 同步。沿用 `server/task-status.ts` 的七项 `STATUS_TO_GITHUB` 映射，保留自定义 `gh:<project>:<option>` 标识。未设置和缺失列只读，等待态由记录推导。

### 界面与依赖检查

- [ ] 延用 `ui/styles.css` 的单色自适应设计。背景、文字、边框和字体分别读取 `--color-background-*`、`--color-text-*`、`--color-border-*`、`--font-sans`，提供浅色、深色和系统字体回退。禁用、选中、警告等含义同时用文字或图标表达。
- [ ] 宿主来源的名称和品牌键仅在 `HOST_REGISTRY` 维护。按消息记录的宿主取标识，Worker 用其提供方。网页统一用 `ui/components/Icons.tsx` 的 `AgentBrandIcon`，原生端用 `claude-code/sidebar/icons.ts` 的 `brandSvg`，不要在业务面板复制图标或来源映射。
- [ ] 用窄面板、长路径、长对话、宽表格和代码块测试。正文可折行，宽内容局部横滚，操作按钮不被挤出。菜单靠近边缘时翻转或限高滚动，避免被父容器裁剪。回归 `tests/menu-position.test.ts` 和 `tests/session-conversation.test.ts`。
- [ ] 新增用户文案全部经 `t()`，包括提示、空态、错误和无障碍标签，禁止硬编码。`ui/i18n/locales/` 的 `en`、`zh-CN`、`zh-TW`、`ja`、`ko`、`de`、`fr`、`es`、`pt-BR`、`ru` 十份字典同步键和插值，运行 `tests/i18n.test.ts`。
- [ ] 持久状态经 MCP 仅限应用的工具写回后端，禁止用 `localStorage`、`IndexedDB` 或 `cookie`。`dist/ui/index.html` 必须是自包含单文件，按独立包门禁严格 `< 1 MiB`。通用 CI 的 `< 10 MiB` 检查不能替代该门禁。
- [ ] 在 `bridge.connect()` 前订阅所需的工具输入、结果和主题变化，卸载时取消订阅。`ui/bridge/mcp-app-bridge.ts` 必须先注册 `app.ontoolinput`、`app.ontoolresult`、`app.onhostcontextchanged` 再调用 `app.connect()`，用 `tests/ui-bridge.test.ts` 验证初始消息不会丢失。
- [ ] 同步修改 `ui/App.tsx` 和 `claude-code/sidebar/sidebar.ts` 的动作、参数、错误处理和刷新时机。共用 `ui/utils/` 的纯逻辑。对同一操作验证两端成功、拒绝、取消和切换项目后的迟到响应。
- [ ] 从 `claude-code/sidebar/register.ts` 分别审查类型擦除后的运行时依赖图和含类型导入的完整源码图。只用相对路径，宿主类型取 `server/host-types.ts`，翻译取 `ui/i18n/translate.ts`。禁引第三方包、React、Node、`ui/i18n/index.ts`、`server/data-dir.ts`，禁用原生定时器，仅在入口用 `$.clock`。同时运行 `tests/claude-sidebar.test.ts` 与治理门禁，前者跳过纯类型导入。

## 五、后端开发与 MCP 上下文预算

### 初始化简报 + 按需查询

在基线 `3474160` 中，`server/index.ts` 在打开时仍可返回快照，`list_tasks` 支持 `statuses` 筛选，尚无下述分页参数。下表按 [PR #247 落地契约](https://github.com/iceginqxf-rgb/harness-workstream/pull/247)（合并提交 `ae1413e`）验收。

| PR #247 落地契约 | 返回内容与预算 | 回归检查 |
| --- | --- | --- |
| `open_workstream` | 目标 `< 8 KiB`。仅给进度、列计数、优先任务、活跃及待审 Worker、待处理事项数量 | 未绑定、未初始化、路径受阻也返回简报。打开不确认交付，详情按需用 `read_task` 或 `list_workers` |
| `list_tasks` | 默认页目标 `< 8 KiB`，默认排除 `done`、`canceled`。显式非空 `statuses` 优先，`includeDone: true` 可查历史 | 先过滤、排序再分页。`limit` 默认 30、上限 200，`offset` 从 0 开始。显式大页仍受单帧硬上限约束 |
| `take_over_workstream` | 进度、任务、运行中 Worker、待审结果和 Inbox 分章节分配预算 | 用大量长标题任务挤压响应，仍须保留运行中外部 Worker 的 ID 和恢复监听提示。标明原生子代理不能跨宿主续接，接手不代替复核 |
| `app_get_snapshot` | 仅此应用工具提供项目全景，超限时允许摘要和截断提示 | 严禁向模型工具的文本或结构化结果泄露 `detectedClis` 或全量 `WorkstreamSnapshot`。侧栏收到简报后按绑定项目另取快照 |

**排序与翻页验收（PR #247 落地契约）**

1. 简报和任务页共用 `in_progress → in_review → staging → todo → backlog` 顺序，自定义列排在其后、终态之前。同状态按 `priority` 从高到低（`Urgent → High → Medium → Low`，缺省 `Medium`），再按 `updatedAt` 降序，最后用任务 ID 稳定排序。
2. 用多列看板、超长中文标题和历史任务测量完整响应。预算不足时缩短标题、压缩列说明，保留计数和筛选标识。只要当前位置还有匹配记录，每页至少返回 1 条。空结果或越过末尾才返回空页。
3. 例如请求 30 条只装下 23 条，下一页从 `offset=23` 开始。按实际返回数递增，直到 `hasMore` 为假。固定数据集逐页合并后检查无重复、无遗漏。

### 工具与权限边界

- **按完整帧计算大小**，遵守 `server/mcp-result.ts` 的 `TOOL_FRAME_BYTES` 和 `server/mcp-frame.ts` 的 `FrameLimitedTransport` 限制，工具响应单帧 JSON-RPC 严格 `< 512 KiB`。按序列化后的 UTF-8 字节计入请求 ID、信封、转义、文本、结构化内容和换行。正常、错误和截断路径都测，参考 `tests/mcp-frame-limit.test.ts`。不可拆分的 HTML 资源帧另受 `< 1 MiB` 限制。
- **校验编排权**时，新增规划、派工、恢复工具统一经 `resolveOrchestratorRuntime` 调用 `requireOrchestrator`。只读查看不抢权。用户明确同意后才能调用 `take_over_workstream`，接手后验证旧端不能再派工。合并等敏感操作仍要独立核对目标和审批。
- **隔离模型与界面工具**时，界面工具使用 `APP_ONLY_META`。对会丢弃 `_meta` 的宿主，在模型通道设置 `WORKSTREAM_EXPOSE_APP_TOOLS=0`，从注册阶段排除整个 `app_*` 工具集。验证工具列表中不可见且直接调用也失败，禁止仅靠隐藏按钮隔离权限。
- **校验项目路径**时，复用 `server/workspace-guard.ts` 的 `isDisallowedWorkspaceRoot`，同时检查输入路径和解析符号链接后的真实路径。拒绝系统根、用户主目录、临时目录本身及已知宿主点目录缓存，例如 `.codex/plugins/cache/`、`.claude/plugin-cache/`，也拒绝指向这些位置的符号链接及经父级链接绕入的路径。普通仓库仅因名为 `plugin-cache` 不能被拒。已绑定路径被换成指向另一仓库的链接时，不得静默跟随。

### 跨进程写入

先确定操作需要的锁，沿既有调用顺序获取，禁止反向嵌套。不同操作不必共用一把大锁。

| 操作 | 获取顺序与临界区 |
| --- | --- |
| 选仓及受绑定保护的派工、恢复 | `ProjectPicker.serialize` 先取 `picker-binding`，复查 `bindingVersion`，避免等待期间换仓后误写。恢复时按需先锁工作树 `lockWorktree` 再取共享写入槽 `lockWorkspaceWriteSlot` |
| 项目状态与编号迁移 | 状态读改写用 `server/state-lock.ts` 的 `withStateLock`。`server/renumber.ts` 的 `adoptIssueIds` 依次取迁移用的 `lockWorktree`、`withStateLock`、`withInboxLock` |
| 审批和交付 | `server/storage.ts` 的 `withDeliveryTask` 先 `withInboxLock` 后 `withTaskLock`。锁内重读任务身份、来源及审批状态，防止重复消费 |

同步文件锁只包住必要的磁盘读取、合并与写入，不在其中等待网络、CLI 或异步操作。按 `writeJsonAtomic` 的做法先写同目录临时文件，再用 `renameSync` 原子替换。原子替换仍需读改写锁防止丢失更新。用 `finally` 释放锁，竞争超时返回可重试错误，禁止抢占活进程的锁。

### 未来与 Rail、检索服务的边界

这是设计约束。与 Rail 合并时保持 Task 和 Artifact（产物）为中心，保留项目、任务源、任务 ID 与产物引用的关联。按需检索或向量数据库只能作为可重建索引。查询先限定项目、来源和权限，仅返回有限条命中摘要和可回查的引用，详情回到原记录读取。禁止把全库内容塞进初始化简报，检索命中也不能直接改任务或批准交付。

## 六、功能迭代全宿主影响矩阵与 PR 验收清单

以下内容可直接粘贴到 PR 或评审意见。每行填写实际影响、验证结果与证据，不适用项写明原因。列出的场景用于选择回归范围，不能将未执行项勾为通过。

### 宿主影响矩阵

| 宿主 | 关键路径 | 本次影响与验证证据 |
| --- | --- | --- |
| AGY（Antigravity） | `host-bound`，共享网页侧栏、Hook、原生与外部 Worker、`run_command` 监听 | |
| Claude Desktop（Claude Code 插件） | `host-bound`，原生侧栏、Hook 转译、`claude` 原生分流、`bash` 监听 | |
| Codex Desktop | `host-bound`，绝对路径打开、共享网页与纯对话、包内运行、外部 CLI、`wait` 唤醒 | |
| Grok Bot | `picker`，桌面连接器纯对话、默认隐藏 `app_*`、单仓与双源锁、外部 CLI、`wait` 唤醒 | |

### 交付与评审

- [ ] 写明任务、分支、基线、实际提交和变更消费者。按[工程流程](workflow-profile.md)记录每条命令的退出码、结果与未覆盖项，更新受影响的文档入口。
- [ ] 填完四端矩阵，验证双侧栏动作一致、任务状态只读、窄屏和明暗主题可用。纯对话模式无需侧栏也能完成工作。新增文案已同步十份字典。
- [ ] 检查项目隔离、双源切换、显式接手、旧端拒绝派工、审批不可重放。检查 Worker 启动、恢复、中断、防递归、监听与交接。
- [ ] 核对模型工具和应用工具边界，记录简报、默认页与最大帧实测字节数，复核分页完整性。
- [ ] 执行 `pnpm install --frozen-lockfile`、`pnpm typecheck`（即 `tsc --noEmit --noUnusedLocals --noUnusedParameters`）、`node --import tsx --test tests/governance-gates.test.ts`、`pnpm build`。
- [ ] 执行 `pnpm build:codex`、`pnpm build:grok-bot`，确认单文件 UI 非空且小于 1 MiB、两个独立包无符号链接并能离线启动。
- [ ] 将 `CHROME_BIN` 指向可执行的 Chrome，运行 `CHROME_BIN="$CHROME_BIN" pnpm test`。核对报告含设置页和会话浏览器用例，缺少变量时这些用例不会注册。
- [ ] 改动 Claude Code 文件后运行 `claude plugin validate .` 并记录警告。运行 `git diff --check`，已暂存的变更另跑 `git diff --cached --check`，用 `git status -sb` 核对文件范围。
- [ ] 总指挥用 `spawn_validator` 派发独立只读评审，指定任务、实现 Worker 和待审分支或 PR。按计划核对实际差异、消费者、回归证据与权限边界，记录 `VERDICT: PASS` 或 `VERDICT: REJECT` 及依据。修复后复核最新提交，评审通过不自动授权合并或发布。
