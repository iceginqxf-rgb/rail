# AGENTS.md — harness-workstream

last-verified: 2027-01-01

下文的插件根目录为 `packages/hosts`。`server/` 对应 `packages/core/server/`，`ui/` 对应 `packages/ui/`。服务端与网页分别构建到 `packages/core/dist/`、`packages/ui/dist/`。监听器实现在 `packages/core/scripts/watch-worker.mjs`，插件保留同名薄入口。

Instructions and engineering guardrails for coding agents working in this repository.

动手前请按[全栈开发约束](docs/DEVELOPMENT-STANDARDS.md)确认修改边界，交付时逐项核对四宿主影响矩阵。

## Project Mission

`harness-workstream` 支持 Antigravity、Claude Code、Codex Desktop 和 Grok Bot，四个宿主共享服务端和 watcher。下文以 Antigravity 为例，宿主差异见 [Hosts](docs/ARCHITECTURE.md#7-hosts)。

- The **main Antigravity conversation** acts as the **Orchestrator** (plans, decomposes deliverables into tasks, spawns/resumes workers, reviews structured handoffs, asks the user only for real decisions).
- The **right sidebar (MCP App `aux_pane`)** has six built-in panels. Tasks, Agents and Inbox stay open. PRs, Files and Settings open from the tab menu. Worker sessions are dynamic. Threads and ledger records live in the backend without a ThreadsTab.
- **Local Coding Agent CLIs** (`codex`, `droid`, `pi`, `claude`, plus native `antigravity` subagent fallback) run as isolated background workers in backend-managed git worktrees so Gemini quota can be conserved and models/effort levels can be switched per role.

## Repository Map

```text
harness-workstream/
├── .claude-plugin/             # Claude Code manifest (MCP server, hooks path) and local marketplace
├── claude-code/                # Claude Code entry points: hooks.json, hook.mjs, mcp-server.mjs
│   └── sidebar/                # Native sidebar source, staged as TypeScript by scripts/build-claude-sidebar.mjs
├── codex/
│   ├── .agents/plugins/marketplace.json  # 本地 marketplace
│   └── harness-workstream/     # 独立插件清单、MCP、Hook、Skill 和生成的 runtime/
├── grok-bot/                   # 桌面连接器入口、分发清单、Bot Skill 和生成的 runtime/
├── plugin.json                 # Antigravity plugin manifest (strictly allowed fields only)
├── mcp_config.json             # Stdio MCP server registration (${PLUGIN_ROOT}, ${PLUGIN_DATA})
├── hooks.json                  # SessionStart, PreInvocation, PreToolUse and Stop
├── hooks/
│   ├── track-workspace.mjs     # Workspace discovery and mode reminders
│   ├── pre-tool-use.mjs        # Runtime guardrails for active Orchestrator sessions
│   └── stop-check.mjs          # Fallback for unreviewed failures and completions
├── skills/workstream/SKILL.md  # /workstream Orchestrator playbook
│   └── claude-code.md          # What Claude Code replaces in the playbook
├── agents/ws-worker.md         # Built-in Antigravity worker fallback subagent
├── rules/AGENTS.md             # Always-on plugin rule when enabled
├── assets/logo.svg             # Square plugin icon (high contrast, ~10% margin)
├── server/
│   ├── index.ts                # MCP Server + ui://workstream/app.html resource + tools
│   ├── types.ts                # Shared TypeScript interfaces
│   ├── data-dir.ts             # Data folder, host and native provider
│   ├── orchestrator.ts         # Which host orchestrates, and the takeover
│   ├── task-label.ts           # Name and ID of a task by its Issue
│   ├── renumber.ts             # Moves task IDs to their Issue numbers
│   ├── task-status.ts          # Browser-safe shared task status contract
│   ├── schemas.ts              # Zod validation schemas (Task, Handoff, AskUser, GitHub Project, etc.)
│   ├── storage.ts              # File-as-truth WorkstreamStore
│   ├── github/github-sync.ts   # GitHub Issues + Projects v2 incremental sync via `gh`
│   └── workers/
│       ├── types.ts            # WorkerCliAdapter contracts
│       ├── adapters.ts         # codex / droid / pi / claude / antigravity adapters
│       ├── runner.ts           # Background worker process, git worktree & handoff runner
│       ├── hosted-runner.ts    # Claude Code: hands each worker to a detached worker-host.ts
│       ├── launchd.ts          # Verifies the macOS relay and waits for job removal before dispatch
│       ├── worker-relay.ts     # Checks launchd project access and passes fd 3 to the detached host
│       ├── worker-host.ts      # Receives work on fd 3 and owns the CLI through retries and handoff
│       └── worker-owner.ts     # Which process runs a worker, and how others make it stop
├── ui/
│   ├── index.html
│   ├── main.tsx
│   ├── App.tsx                 # MCP App bridge + six built-in panels and dynamic sessions
│   ├── styles.css              # Host theme variables & monochrome adaptive styling
│   ├── types.ts                # Snapshot types mirroring server responses
│   └── components/             # Tasks, Agents, Inbox, PRs, Files, Settings and sessions
├── scripts/build-codex-package.mjs  # 整理可独立复制的 Codex 运行目录
├── scripts/build-grok-bot-package.mjs  # 生成运行目录或单服务连接器 JSON
├── scripts/lib/stage-runtime.mjs  # 两个独立包共用的运行文件和依赖复制逻辑
├── scripts/watch-worker.mjs    # Single-worker and wave watcher
├── tests/                      # Node test runner suites
│   ├── fixtures/launchd.mjs    # Isolated launchctl observations and failure injection
│   └── worker-lifetime.test.ts  # Server exit, worker survival and interruption recovery
├── docs/workflow-profile.md    # Gates, ownership and evidence
└── docs/ARCHITECTURE.md        # Detailed protocol and lifecycle architecture
```

## Development Commands (from packages/hosts)

```bash
pnpm install --frozen-lockfile  # Install locked dependencies
pnpm typecheck      # Type-check server, UI, and tests
pnpm build          # Build ../core/dist/index.js and single-file ../ui/dist/index.html
pnpm build:codex    # 构建服务端与 UI，生成 codex/harness-workstream/runtime/（不提交）
pnpm build:grok-bot # 构建服务端与 UI，生成 grok-bot/runtime/（不提交）
pnpm build:server   # Build MCP server only
pnpm build:ui       # Build single-file MCP App UI only
pnpm test           # Run tests (node --test)
pnpm dev:ui         # Vite dev server for UI iteration
```

## Strict Engineering Guardrails

1. **`plugin.json` schema**: Only include allowed top-level fields (`name`, `displayName`, `description`, `logo`, `suggestedPrompts`, `version`, `author`, `homepage`, `repository`, `disabled`). Unknown top-level fields are silently discarded by Antigravity.
2. **Hook protojson contract (`hooks/*.mjs`)**:
   - All stdin/stdout keys MUST use **camelCase** matching Antigravity's hook schemas.
   - Always emit valid JSON to stdout and exit `0` when failing open.
   - Inactive PreToolUse and Stop calls MUST immediately return `{}`. SessionStart / PreInvocation may record discovery context via the tracker.
   - `PreToolUse` blocks only via `{"decision":"deny","reason":"..."}`.
   - `Stop` continues only when `continuationActive` is `false`.
3. **四个宿主**:
   - Follow the [multi-host design](docs/MULTI-HOST-ARCHITECTURE.md) when adding a host. Register capabilities in one place. Keep host-specific `if/else` branches out of the core. Hosts must never import one another, even for types.
   - Design for real user workflows. Prefer simple product rules such as explicit takeover. Avoid redundant safeguards for hypothetical, extremely rare races. Preserve ownership and approval checks.
   - All hosts work on the same `.workstream/` in a project. Only the Worker settings are separate. Take names from `server/data-dir.ts` or `hooks/plugin-data.mjs`, never write them out. One host orchestrates at a time (`server/orchestrator.ts`): a new tool that plans or delegates calls `resolveOrchestratorRuntime`.
   - 以 `isNativeWorker(meta)` 或 `cli.native` 判断是否原生，禁止按提供方名称判断。Codex Desktop 和 Grok Bot 的 `nativeProvider` 为 `null`。
   - Keep Claude Code entry points and host instructions in `.claude-plugin/`, `claude-code/` and `skills/workstream/claude-code.md`. The adapter `claude-code/hook.mjs` translates payloads. Change shared Hook rules in `hooks/`.
   - Select lifecycle capabilities in `server/index.ts` (session project and MCP App resource). Keep process management in `server/workers/`. All hosts use the same `HostedWorkerRunner`, project records, tool schemas and handoff protocol.
   - Both sidebars share `ui/utils/` and `ui/i18n/translate.ts`. Update sidebar actions in both `ui/App.tsx` and `claude-code/sidebar/sidebar.ts`.
   - Check the runtime imports reachable from `claude-code/sidebar/register.ts` after type erasure. Use only relative paths, no packages, React, Node or native timers. Use `$.clock` in the entry point. Audit the source graph including type imports separately. The module test in `tests/claude-sidebar.test.ts` skips type-only imports. Use `ui/i18n/translate.ts` and import host types from `server/host-types.ts`. Keep `ui/i18n/index.ts` and `server/data-dir.ts` out of the sidebar graph.
   - 仓库根目录禁止新增 `.mcp.json` 或 `hooks/hooks.json`。 Claude Code loads both by default, and `.mcp.json` also loads in every session on this repository.
   - Codex 的入口、Hook 和 Skill 放在 `codex/harness-workstream/`。仅从包内 `runtime/` 加载共享代码，UI 小于 1 MiB。打开项目必须显式传入真实仓库的绝对路径。
   - Grok Bot 的入口和 Skill 放在 `grok-bot/`。入口仅从包内 `runtime/` 加载服务，默认不暴露 `app_*` 工具。连接器 JSON 只写本机绝对路径，不写机密。用 `select_project` 显式选仓。
   - `plugin.json`、`.claude-plugin/plugin.json`、`codex/harness-workstream/plugin.json`、`grok-bot/plugin.json` 与 `package.json` 的 `name` 和 `version` 必须一致，MCP 服务端版本同步。MCP App 客户端单独维护版本，详见 [Hosts](docs/ARCHITECTURE.md#7-hosts)。修改 Claude Code 文件后运行 `claude plugin validate .`。
4. **GitHub Projects v2 CLI multi-account safety**:
   - NEVER call `gh auth switch`.
   - Always scope `GH_TOKEN` per command: `gh auth token -u <owner>` with fallback to `gh auth token`.
   - Preserve the seven canonical mappings in `server/task-status.ts` (`backlog` → Backlog, `todo` → Todo, `in_progress` → In Progress, `in_review` → In Review, `staging` → Staging, `done` → Done, `canceled` → Canceled). Preserve custom IDs as `gh:<project>:<option>`. Unset and missing columns are read-only. Waiting is derived.
   - Keep task status read-only in both sidebars. Lists and boards display and filter status. Only the workflow and GitHub Projects sync change it.
   - Do NOT hardcode agent-attribution HTML comments (e.g. `<!-- rail:agent ... -->`) inside the plugin; that belongs in user-controlled skills such as `rail-kanban`.
5. **Zero-directory-exposure UX**:
   - Do NOT ask users to configure workspace directories, git worktree paths, shared folder paths, or handoff schema file paths in the Settings UI.
   - Settings exposes global language, known projects, workstream switching/creation, delegation mode, default CLI / model / effort and per-role overrides. Save Worker settings and mode to the host's own profiles file in `.workstream/`. Global `profiles.json` supplies language and an initial template. Ignore legacy `worker-profiles.json`.
6. **MCP App CSP & Isolation**:
   - `../ui/dist/index.html` MUST compile to a single self-contained HTML document via `vite-plugin-singlefile` (under 1 MiB).
   - Register `app.ontoolinput`, `app.ontoolresult`, `app.onhostcontextchanged` BEFORE calling `app.connect()`.
   - Do not rely on `localStorage`, `IndexedDB`, or cookies for persistent state; persist everything via MCP app-only tools.
   - Use host CSS variables (`--color-background-*`, `--color-text-*`, `--color-border-*`, `--font-sans`) with safe light/dark fallbacks.

## Worker lifecycle

- Inline `plan.md` by default unless `includePlan=false`. Start and resume Pi with `pi --mode json`. Keep pending Inbox decisions in `.workstream/pending-questions.json`.
- Attach a single or wave watcher after every external launch or resume. Review the exact worker on notification. Prefer resuming the same session after `worker_exited_without_handoff`. Stop prioritizes unreviewed failures and reminds about completions once no workers are running in the active source.
- Preserve `autoNotifyOrchestrator` for compatibility. It does not disable watchers or Stop. The sidebar only reports worker results on manual Report. Consult the [workflow profile](docs/workflow-profile.md) for verification and acceptance evidence.

## Roadmap

- **Phase 1 (Current MVP Skeleton)**: Core MCP server, file-as-truth store, Handoff Zod gate, 5 CLI adapters + background worktree runner, GitHub Projects v2 incremental sync via `gh`, hooks, `/workstream` skill, and six built-in sidebar panels.
- **Phase 2 (Hardening & Live Loops)**: Real-time SSE/incremental transcript tailing, `pi` CLI native JSON event parser alignment, automated PR CI/review follow-through, GitHub webhook/Actions sync installer helper, silent check-in cron templates.
- **Phase 3 (Multi-Workstream & Fleet)**: Switching multiple workstreams in the sidebar, Fishbone Epic progress analytics, cost/quota telemetry per CLI provider.
