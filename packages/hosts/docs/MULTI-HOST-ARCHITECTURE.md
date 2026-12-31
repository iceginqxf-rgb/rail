# Workstream 多宿主注册制架构

last-verified: 2026-12-31

## 1. 设计原则与真实使用前提

一个项目同一时间只由一个宿主里的总指挥（Orchestrator）编排。换框架时，用户在新窗口点「接手」，新总指挥先看计划、在途 Worker 和待审结果，再继续派工。旧端可以围观。多个框架同时打开时，通常各做一个项目，数据按项目目录隔离。独立调用的 CLI 一律只做 Worker，不能成为总指挥。

优先用简单的产品规则解决问题。例如，用显式接手确定谁能派工，用项目单选避免把指令发错仓库。不要为假设两端在毫秒内反复争抢同一项目而堆叠补丁。能造成越权、重复审批或数据丢失的问题仍须处理。

- **已实现基线（`b881e56`）**：Antigravity 和 Claude 桌面版（Claude Code 插件）共享项目记录和执行引擎。两端入口见 [Hosts](ARCHITECTURE.md#7-hosts)。宿主类型在 `server/host-types.ts` 定义，设置和原生提供方由 `server/data-dir.ts` 选择。
- **演进目标**：接入 Codex 桌面版和 Grok Bot + Page 时，以能力注册替代分散的宿主判断。下文的描述符、`UiHostBridge` 和项目切换规则是设计契约，尚未作为统一接口上线。

## 2. 三块分层与依赖铁律

下图表示目标依赖方向。箭头从使用方指向它调用的能力，跨进程调用经 MCP。

```mermaid
flowchart TD
    H["宿主注册层（第 2 块）"]
    W["公共网页 UI（ui/）"]
    N["原生渲染壳"]
    P["纯展示逻辑（ui/utils/ 与 i18n）"]
    G["公共内核（项目归属与权限）"]
    T["本地项目资产树（第 1 块）"]
    R["执行与交付（第 3 块，HostedWorkerRunner）"]
    H -->|"接入 UiHostBridge"| W
    H --> N
    W --> P
    N --> P
    W -->|"经 Bridge 调用 MCP"| G
    N -->|"调用 MCP"| G
    G --> T
    G --> R
    R -->|"写回运行与交付记录"| T
```

- **公共内核（第 1 + 3 块）** 在项目的 `.workstream/` 中保存资产树。GitHub 模式关联 Issue 和 Projects v2，私有模式使用本地 Task。两种模式都从 Task 查找 `plan.md`、产物、关联的 Issue 与 PR、Worker 记录和 Inbox 问题。关联按任务 ID 建立，不要求文件都放进同一目录。内核检查项目归属和操作权限。两端的 `server/index.ts` 已统一创建 `HostedWorkerRunner`，由独立的 `worker-host.ts` 运行 `WorkerRunner`，负责外部 CLI 的启动、恢复、重试和交接。
- **公共展示层** 分为纯逻辑和网页组件。`ui/utils/` 和 `ui/i18n/translate.ts` 负责格式、文案和展示规则，零 React、零 Node 依赖。公共网页 UI（`ui/`）在此基础上用 React 渲染。原生壳只取纯逻辑，不加载网页组件。
- **宿主注册层（第 2 块）** 为每个新宿主保留独立目录，只放安装注册入口（MCP、Hooks、Skill、清单）和薄桥接或原生渲染壳。**宿主之间严禁互相 import**，包括类型。公共内核读取注册能力，不按具体宿主写二元 `if/else`，也不反向加载宿主实现。现有入口保留原位。

## 3. 归属与权限总表（Scope & Ownership）

| 归属 | 管什么 | 换宿主或项目时 |
| --- | --- | --- |
| 项目 | Task 树、计划与产物、Issue/PR 关联、Worker 运行态、Inbox | 接手沿用原记录，切换后仅加载新项目的记录 |
| 当前总指挥 | 规划、派工和恢复等编排权 | 换宿主时必须由用户明确「接手」，再调用 `take_over_workstream` |
| 框架 + 项目 | 默认 CLI、模型、思考强度、角色覆盖与委托模式 | 读取本宿主在该项目的 `profilesFile`，不覆盖上一端的偏好 |
| 全局用户 | 界面语言、已知项目列表 | 不跟随 Task 或项目切换。当前各宿主使用各自的插件数据目录，尚未跨宿主合并 |
| 当前框架 | 新派工时谁是 Native Worker，谁走外部 CLI | 按 `nativeProvider` 决定。已有 Worker 按 `isNativeWorker(meta)` 判断，接手不会迁移原生子代理 |

**读写分离。** 查看快照、日志和计划随时可用，不抢编排权。首次认领和接手由后端记录。当前规划和委托工具经 `resolveOrchestratorRuntime` 调用 `requireOrchestrator` 检查宿主，Hooks 另核对会话。高危操作统一由后端按动作核验项目、权限和所需审批。接手不等于批准合并 PR，隐藏按钮也不能代替后端检查。

## 4. 宿主「注册制」契约（Host Capability Descriptor）

每个宿主向 `Host Registry` 注册一份声明。公共代码按 `id` 查能力，宿主差异集中在登记处。

| 字段 | 含义与约束 |
| --- | --- |
| `id` | 稳定且唯一的宿主标识，沿用 `antigravity` 和 `claude-code` 等已保存的值 |
| `displayName` | 接手提示和设置中使用的可读名称 |
| `brand` | 图标等品牌资源，供侧栏和会话记录展示 |
| `profilesFile` | 项目内独立的 Worker 配置文件名，兼容已有文件 |
| `nativeProvider` | 原生子代理的提供方标识，允许 `null`。Grok Bot 全部调用外部 CLI |
| `workspaceMode` | `'host-bound'` 或 `'picker'`，决定项目从哪里来 |
| `uiTier` | `'shared-web'` 或 `'native-shell'`，决定复用哪一层界面 |
| `wakeupMode` | 后台 watcher、等待工具或 Page 回执，指定如何通知总指挥复核结果 |
| `installEntry` | 宿主安装入口，定位清单、MCP、Hooks 和 Skill 的注册方式 |

## 5. `UiHostBridge` 复用契约

公共网页 UI 只通过以下四类动作接触宿主。桥接负责转换调用和返回结果，授权与业务判断留在后端。

| 动作 | 职责 |
| --- | --- |
| `callTool` | 在当前项目上下文调用 MCP 工具，返回结果或错误 |
| `sendToOrchestrator` | 向总指挥发送用户指令、接手请求或换台提示，反馈是否送达 |
| `openFile` / `copyText` | 让宿主打开文件或复制文本，能力不可用时明确提示 |
| `theme` | 提供当前主题并传递变化，供网页应用宿主样式 |

支持 HTML + React 的 Antigravity、Grok Bot Page 以及未来若支持 WebView 的 Codex 桌面版走 `shared-web`。抽出桥接后，各端只需实现薄 Bridge 即可复用整套网页，无需重写面板。仅提供原生组件的 Claude 桌面版走 `native-shell`，用 `claude-code/sidebar/` 绘制控件，复用纯展示逻辑和同一套 MCP 工具。

## 6. 项目确定与切换规则（`host-bound` vs `picker`）

- **`host-bound`**：Antigravity（AGY）、Claude 桌面版和 Codex 桌面版由宿主提供当前项目。目标是锁定窗口项目，不显示项目切换器。当前两端仍保留已知项目入口，例如 Claude 桌面版未绑定项目时可从列表选择。
- **`picker`**：Grok Bot Page 默认列出已知项目，支持添加本地仓库。进入工作时一次有且只能选一个仓库。未选择时只展示选择入口，不能派工。选中项目不自动接手。

**阶段运行期只锁定 Page 的项目选择器。** 当且仅当以下三项同时成立时禁止切换。

1. 已选中项目，且本地目录仍有效。
2. 当前宿主正是该项目的总指挥。
3. 该项目至少有一个 Worker 处于 `running`、`pending`，或已到终态但结果仍待审查。待审沿用接手清单的口径，即 `hasWorkerResult(w)` 为真，且未归档、未确认。

最后一个 Worker 完成后，审查完结果才算阶段收尾。主动中断最后一个在途 Worker 且无待审结果时自动解锁，意外退出需复核。另一端接手或项目目录失效时也自动解锁。只读围观其他宿主编排的项目时，即便有 Worker 正在运行也可自由切换。

切换成功后清空旧项目的临时输入和草稿，加载新项目快照，并通过 `sendToOrchestrator` 向总指挥发送换台提示，说明从哪个项目切到了哪个项目。旧项目的计划、Inbox 和运行记录保持原样。

## 7. 四宿主能力蓝图对照表

状态指宿主接入进度。项目模式和界面分级采用目标契约，规划项须在实际接入时验证。

| 宿主 | 状态 | 项目模式 | 界面 | 原生提供方 | 唤醒方式 |
| --- | --- | --- | --- | --- | --- |
| Antigravity | 已实现 | `host-bound`（目标） | `shared-web`，MCP App | `antigravity` | `run_command` 后台 watcher |
| Claude 桌面版 | 已实现 | `host-bound`（目标） | `native-shell`，Claude Code mod | `claude` | Bash 后台 watcher |
| Codex 桌面版 | 规划 | `host-bound` | 支持 WebView 时用 `shared-web`，否则评估原生壳 | 待确认子代理能力 | 拟用等待工具 |
| Grok Bot + Page | 规划 | `picker` | `shared-web`，Page | `null` | 拟用 Page 回执 |

## 8. 最小前置底座与新宿主接入 Checklist

先做三个小步，不过早搬迁全仓目录。

1. 将 `tsc --noUnusedLocals --noUnusedParameters` 锁进 CI，防止废弃分支和适配代码回流。当前 `pnpm typecheck` 仍为 `tsc --noEmit`，严格检查是后续工作。
2. 遵循三次法则。第三个宿主接入时归纳已有差异，抽出 `Host Registry` 与 `UiHostBridge`，用真实接入需求确定接口。
3. 停止不必要的物理目录重命名，保留已有清单路径、构建入口和用户配置。先约束依赖方向。

**接入清单**

- [ ] 登记九个字段，检查 `id` 和 `profilesFile` 不冲突，验证旧项目可继续使用。
- [ ] 在独立目录完成安装注册，验证 MCP、Hooks、Skill 和清单。检查源码及类型依赖，确保宿主互不引用。
- [ ] 按项目模式验证窗口绑定或单选、锁定、解锁、清草稿和换台提示。分别验证只读围观、显式接手、旧端禁止派工和审批不可绕过。
- [ ] 按界面分级验证四类桥接动作或原生壳。检查语言、主题、任务状态只读及两端操作一致性。
- [ ] 验证原生与外部 Worker 分流、启动、恢复、中断和交接。按 `wakeupMode` 验证通知、待审结果和 Inbox，接手后能继续跟踪外部 Worker。
- [ ] 更新[模块注册表](architecture/module-registry.md)和已实现宿主说明，附新宿主冒烟记录和原有宿主回归证据。

**必过门禁**：遵循[工程流程](workflow-profile.md)，依次执行 `pnpm install --frozen-lockfile`、`pnpm typecheck`、`pnpm build` 和配置 `CHROME_BIN` 后的 `pnpm test`，再检查清单白名单及单文件 UI 大小。另跑 `pnpm exec tsc --noUnusedLocals --noUnusedParameters` 和 `git diff --check`。确认 `tests/governance-gates.test.ts` 通过，改动 Claude Code 文件时再跑 `claude plugin validate .`。
