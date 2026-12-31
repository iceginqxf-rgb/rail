# harness-workstream Architecture

last-verified: 2026-12-30

扩展宿主、Worker 或 MCP 工具时，请按[全栈开发约束](DEVELOPMENT-STANDARDS.md)核对注册步骤、权限边界和响应预算。

This document defines the architecture of `harness-workstream`, adapting Factory Workstream orchestration mechanics to Antigravity's plugin, MCP App, and lifecycle hook primitives, while integrating a **standalone GitHub Projects v2 incremental sync layer** and **pluggable local Coding Agent CLIs**.

## 1. High-Level Topology

The diagram and workspace discovery rules below describe Antigravity. See [§7 Hosts](#7-hosts) for Claude Code’s session project, separate Worker settings, native sidebar and worker lifetime.

```text
Antigravity Desktop
├── Main conversation (/workstream Orchestrator)
│   ├── Background watcher → host task notification → review handoff
│   └── Lifecycle hooks → workspace tracking, tool guard, Stop reminder
└── Sidebar MCP App (ui://workstream/app.html)
    ├── Always open: Tasks, Agents, Inbox
    ├── Tab menu: PRs, Files, Settings
    └── Dynamic worker sessions

Main conversation (stdio) + sidebar (app-only tools)
                   ↓
MCP server (dist/server/index.js)
├── WorkstreamStore → tasks, pending-questions.json, threads, ledger
├── WorkerRunner → worktrees, CLI sessions, events, handoffs
└── GitHubProjectSync → gh → Issues, Projects v2, PRs
```

The six built-in panels have no ThreadsTab. `post_update` and `update_ledger` maintain backend history. Use the main conversation for visible summaries and Inbox for decisions or document review. The [module registry](architecture/module-registry.md) lists public entry points and dependency rules.

## 2. File-as-Truth Storage Layout

When bound to a workspace, state is stored under `<workspace>/.workstream/` (gitignored by default) or fallback `${WORKSTREAM_DATA_DIR}/workstreams/<workspaceHash>/` when no workspace is passed:

```text
.workstream/
├── state.json                  # Active orchestrator conversationId, workspaceRoot, taskSource, GitHub Project config
├── profiles.json               # Antigravity mode, Worker selections and compatibility flag
├── profiles.claude-code.json   # Claude Code settings for the same fields
├── pending-questions.json      # Non-blocking AskUser queue (Queued / Answered / Withdrawn / Dismissed)
├── attention-requests.json     # RequestAttention review items pointing to shared/ or task plan files
├── threads.jsonl               # Multi-thread updates emitted by post_update
├── ledger/
│   └── progress.json           # progressEstimate (0-100), current summary, history[]
├── tasks/
│   └── TASK-1/
│       ├── task.json           # Task status, stage, fields, links and GitHub Issue reference
│       └── plan.md             # Orchestrator-authored plan & "Choices I made"
├── shared/                     # Cross-agent shared memory (deliverables, findings, contracts)
├── handoffs/
│   └── <workerId>.json         # Validated structured handoff JSON
├── runs/
│   └── <workerId>/
│       ├── meta.json           # WorkerRun metadata (CLI, model, effort, worktree, sessionId, status)
│       ├── host.pid            # Owner of this CLI, a dedicated host or the project server
│       ├── events.jsonl        # Normalized stdout/stderr & parsed CLI events
│       ├── handoff-schema.json # Generated JSON Schema passed to CLIs supporting --output-schema
│       └── last-message.txt    # Final agent output captured for handoff extraction
└── worktrees/                  # Backend-managed isolated git worktrees (never shown as user input)
    └── <workerId>/
```

### Settings scope

`<pluginDataDir>/profiles.json` provides the global `uiLanguage` and a read-only initial Worker template. Uninitialized projects only preview this template. Reading profiles never seeds either file, compares timestamps across scopes or imports the legacy `worker-profiles.json` mirror.

`app_update_worker_profile` accepts a language change even without a binding. Project changes require an explicit, allowed absolute workspace root with `.workstream/state.json`. The first project save snapshots `delegationMode`, `defaultProfile`, `roleOverrides`, `autoNotifyOrchestrator` and a project `updatedAt`. Missing or invalid fields fall back to the template and then built-in defaults. The role table is selected as a whole so deleting an override with `null` persists. Mixed changes validate the root first and replace each file atomically, without a cross-file transaction.

Each host’s project file (see [§7 Hosts](#7-hosts)) stores mode, default CLI / model / effort and role overrides. A saved model applies only to the CLI it was saved for. When `spawn_worker` names another CLI without a model, the worker gets the first model that CLI offers. Settings also supports known project selection and task source / board binding. `autoNotifyOrchestrator` round-trips for compatibility and does not control the watcher or Stop.

On the first PreInvocation, the hook selects a unique active project matching the conversation and reads its mode before the template. Explicit `default` suppresses injection. Deduplication tracks the directory and mode per conversation.

### Workspace Resolution

In Antigravity the MCP server process outlives conversations, so the two kinds of caller resolve a missing `workspaceRoot` differently:

- **Sidebar entry points** (`open_workstream({})`, `app_get_snapshot({})`) use the host's MCP `listRoots()`. A host that declares the `roots` capability but reports no root gets an unbound snapshot. Entry points never use `cwd`. An unbound panel also lists the known projects, and picking one binds that panel.
- **Timestamp-gated active-context fallback**: `open_workstream({})` never reads `active-context.json` on a host without the `roots` capability — a file left over by a previous conversation must not re-open its project in a new panel, which is the cross-project hijack. Only `app_get_snapshot` may fall back, and only when the caller passes `acceptActiveContextAfter` (an ISO timestamp): the context binds only if its `updatedAt` parses and is not earlier than the gate (`null`/missing contexts and unparsable timestamps never bind). The panel sets its gate on mount, refreshes it when the user clicks "Connect Current Project" or "Disconnect", and passes it on every unbound poll, so a `/workstream` turn or any new message rewriting the context binds the panel within one poll interval. A project discovered through this shared file stays read-only in Settings until the panel explicitly confirms or initializes it. The **Disconnect / switch** button in the Settings project card clears the panel-side lock and gate only; nothing on the server or in the project changes.
- **Model-side tools** go through `resolveRuntime`, which still falls back to `active-context.json`, then `cwd`.

Both paths reject the home, filesystem root, temp and system directories themselves (`isDisallowedWorkspaceRoot`; projects underneath them stay valid). Entry points answer with `workspaceBlockedReason: 'non_project_dir'`, other tools fail with a readable message, and nothing is written there.

## 3. Task State Machine & GitHub Projects v2 Sync Contract

### Task Source Isolation

`state.taskSource` is `native` (default) or `github_project`. Every `TaskRecord` and `WorkerRunMeta` carries the source it was created under, and only the active one is visible and actionable.

- **Legacy inference** (`inferStateTaskSource` / `inferRecordTaskSource`): a state without the field follows `githubProject.enabled`; a record without it follows the state. Reads never rewrite files. Before the source changes, the inferred value is written into every record, so old tasks keep their source.
- **Scoping**: snapshot, `list_tasks`, `list_workers`, Inbox, Threads and handoffs show the active source. Entries that name no task stay visible. `listAllTasks` / `listAllWorkers` are for bookkeeping only (ID allocation, the single-writer slot, the switch gate, PR matching).
- **Enforcement**: task and worker tools go through `requireActiveTask` / `requireActiveWorker`; a worker must also share its task's source, and a parent its child's.
- **Switching** (`github_bind_project` / `app_bind_github_project`, `app_unbind_github_project`): refused while any worker of either source is `running` or `pending`. Nothing is deleted. Unbinding changes neither Issues nor the board; it clears `owner` / `repo` and keeps `projectId`, so rebinding the same board reuses its item IDs and a different board gets the existing Issues added.
- **Sync gate**: in `native` mode there are no Issue or Project calls (pull, push, auto-sync, issue close), and a native task is never pushed even while a board is bound. PR listing, linking and merging work in both modes.

### Canonical Mapping

| Workstream `status` | GitHub Project v2 `Status` | Meaning |
| --- | --- | --- |
| `backlog` | `Backlog` | Deferred work |
| `todo` | `Todo` | Ready to be started |
| `in_progress` | `In Progress` | Worker actively executing |
| `in_review` | `In Review` | Waiting on human decision, spec approval, PR review, or verification |
| `staging` | `Staging` | Staged for verification |
| `done` | `Done` | Task closed |
| `canceled` | `Canceled` | Dropped (retains history) |

[Shared status contract](architecture/adr/001-shared-status-boundary.md) defines these seven native statuses. Bound boards preserve option order and IDs. Unmatched or ambiguous options use `gh:<project>:<option>` with each ID URI-encoded. An empty option (`gh:<project>:`) denotes Unset. Unset and missing columns retained for existing tasks are read-only. Without a status field ID, board options are also read-only.

Both sidebars display and filter task status. Lists and boards have no status editor or drag targets. The Orchestrator changes status with `update_task` and moves a task into review with `finalize_task_review`. Merge and acceptance can mark a task done. Moving a card on GitHub Projects still updates the local task through sync.

The store derives `waitingTaskIds` from waiting workers and pending questions with a task ID. The UI groups them under `Waiting` without writing an eighth status.

### GitHub Projects v2 Compatibility Rules

1. **Scoped `GH_TOKEN`**: Every `gh` call tries `gh auth token -u <owner>` then `gh auth token` as fallback and injects it into the child process `env.GH_TOKEN`. If neither lookup succeeds, the sync command fails before execution. `gh auth switch` is never called.
2. **Fishbone Tree**: If a task specifies `parentTaskId` and both parent and child have GitHub Issue numbers, `GitHubProjectSync` executes GraphQL `addSubIssue` (`GraphQL-Features: sub_issues`).
3. **Incremental single-flight sync**: `syncAllTasks()` pulls remote board items, reconciles remote → local via `reconcileRemoteProjectItems`, then pushes only the subset selected by `selectTasksNeedingPush` (unlinked tasks, missing remote items, status mismatches, or missing `projectItemId`/`nodeId`). Concurrent triggers coalesce via `syncInFlight`; `isSyncing()` exposes the in-flight state and `maybeAutoSync(minIntervalMs)` fires a throttled background sync.
4. **Transient retry & error classification**: `runGh` retries EOF/timeout/5xx/`ECONNRESET`/`ETIMEDOUT`/network errors up to 2 times with exponential backoff. `classifyGitHubError` maps raw stderr into `network` / `auth` / `not_found` / `unknown`, persisted as `lastError` / `lastErrorCode` / `lastErrorDetail` on `state.githubProject` and cleared on success.
5. **No hardcoded agent badges**: The plugin never posts `<!-- rail:agent ... -->` or similar attribution comments; agent badges belong in user-controlled skills (e.g. `rail-kanban`).

## 4. Multi-CLI Worker Lifecycle & Closed Loop

### Adapter Interface

Each provider in `server/workers/adapters.ts` implements:

- `detect()`: Checks binary availability on `PATH` and standard macOS install locations (`~/.local/bin`, `/opt/homebrew/bin`, `~/.amp/bin`).
- `buildStartCommand(spec)`: Builds `{ command, args, env }` for headless non-interactive execution.
- `buildResumeCommand(spec, sessionId, message)`: Builds `{ command, args, env }` for resuming/steering the same CLI session.
- `parseEventLine(line)`: Extracts session IDs, readable activity lines, errors, and candidate handoff JSON.

### Supported Providers

| Provider ID | Binary | Default Flags | Resume |
| --- | --- | --- | --- |
| `codex` | `codex` | `exec --json -m <model> -c model_reasoning_effort=<effort> --output-schema <file> -o <file> -C <worktree>` | `codex exec resume <sessionId> ...` |
| `droid` | `droid` | `exec -o stream-json -m <model> -r <effort> --cwd <worktree>` | `droid exec -s <sessionId> ...` |
| `pi` | `pi` | `pi --mode json --model <model> --thinking <effort> --print <prompt>` | `pi --mode json --session <sessionId> --model <model> --thinking <effort> --print <message>` |
| `claude` | `claude` | `-p --output-format stream-json --model <model>` | `--resume <sessionId>` |
| `antigravity` | `agy` *(native in Antigravity)* | `agy --output-format stream-json --dangerously-skip-permissions --model <m> -p <brief>`; native: a brief for `invoke_subagent` | `--conversation <id>`; native: `send_message` |

### Skill Sharing Approval

- A dispatch adds the name, description and path of matching skills to the brief only after the user approves each one. This applies to every source: project, `~/.agents/skills`, `~/.gemini/config/skills` and the plugin itself.
- A matching skill without a decision is left out and queued as an Inbox card. An explicit `skills` request fails with the usual unavailable error until every named skill is approved. Automatic matching raises at most as many cards per dispatch as the role may receive skills.
- `server/workers/skill-approvals.ts` binds a decision to the provider, name, description and canonical path, with project skills identified by project root and relative path. A change to any of them asks again. A refusal is kept. `reset_skill_approval` forgets the decision and never grants one.
- Requests and decisions live in `skill-approvals/` in the plugin data directory (mode `0600`). Only the app-only snapshot shows the cards and only `app_answer_question` decides them. The reply sent to the main conversation has the answer without the skill's details.
- Approval controls what Workstream sends. It does not limit native skill discovery or file access of a CLI, and a session that already received a skill keeps it.

### Zero-Directory-Exposure Principle

Users never configure worktree roots, shared folders, or handoff file paths. They select:

- Default & per-role **Provider** (`codex` / `droid` / `pi` / `claude` / `antigravity`)
- **Model** (editable preset or custom ID)
- **Reasoning / Thinking Effort** (provider-specific)

### Closed-Loop Handoff & Wake-Up

1. The Orchestrator creates a task and writes `plan.md`. By default `spawn_worker` inlines it. With `includePlan=false`, the caller supplies the full assignment.
2. The backend prepares an isolated worktree on `ws/<workerId>` when Git has a commit. Otherwise it serializes writing workers in the workspace. It prepares the handoff schema and brief, advances only `todo` to `in_progress` and launches an external CLI or returns a native subagent brief.
3. Immediately after each external launch or resume, the Orchestrator starts `node scripts/watch-worker.mjs <workerId> [moreIds...] --workspace <workspaceRoot>` as a host background task. It polls run metadata and exits to notify the host. A wave barrier can finish early on failure or tail grace expiry. Inspect each result and reattach a watcher for unfinished or resumed workers.
4. The runner validates structured output against `HandoffSubmissionSchema`. After applicable retries, success and partial handoffs yield `completed`, a failure handoff yields `failed`. Returning control or reporting a non-success requests review for tasks in `todo` or `in_progress`. A normal assignment exiting zero without a valid handoff fails with `worker_exited_without_handoff`. A nonzero exit without one yields `process_error`. A successful direct user turn may finish without a handoff.
5. Review the specific worker via `list_workers({workerId})` or `get_worker_logs` to acknowledge it. Omitting `workerId` from `list_workers` acknowledges all selected terminal results, even when handoffs are omitted. Prefer `send_worker_message` to recover the same session. Sidebar polling refreshes state. Manual Report calls `app.sendMessage()` then `app_ack_worker_event`. Stop provides a fallback even when the sidebar is closed.
6. Record merge outcome, verification and user acceptance separately. The merge pipeline can skip verification or run only available scripts. Check actual results even if a task is `done`. Record release evidence separately in the [workflow profile format](workflow-profile.md).

### Unexpected interruptions

Snapshots and `list_workers` share the check in `worker-owner.ts`. For running external workers in the active source, one `ps` call checks all live remote owners against their command lines. Only after the owner is gone does the reader check the CLI. A live PID can be ruled out if its process started after the last metadata write. Missing registration, missing CLI PID, an ongoing release or an inconclusive probe leaves the record alone. A living owner covers output collection and retry gaps. A surviving CLI without an owner keeps the write slot and may have nobody left to collect its handoff.

When both processes are gone, the reader checks the owner, PID, status and update time again and atomically saves `interrupted` with `finishedAt` and `process_exited_unexpectedly`. The session, worktree and logs remain available for `send_worker_message`. This releases the write slot and routes the interruption through the Stop hook's unreviewed failures until acknowledged. An explicit stop stays silent.

### Releasing worktrees

After a confirmed merge, `cleanupMergedHead` removes the worktree and branch of the exact merged revision. Workers that never deliver are covered by `WorkerRunner.releaseAbandonedWorktrees`, which the server runs 30 seconds after it first opens a project and then every 10 minutes. What to release follows from the records on disk, so nothing is queued and a restart loses nothing.

- **Candidates**: `failed` and `interrupted` workers of the active source whose task is `done`, `canceled` or deleted, and `completed` workers of a canceled or deleted task. While a task is open, its workers may be resumed and are left alone.
- **Kept in any case**: a live process, a resume in progress, an active worker on the same task, a native subagent that was only marked as stopped, a worker that ended less than 10 minutes ago, uncommitted or untracked files, a locked worktree, submodules, another branch or an unfinished Git operation. Ignored files keep the directory too, except directories named `node_modules` or `dist`.
- **Only the directory goes.** It is first renamed to `worktrees/.released-<workerId>`, then unregistered and deleted, so an interrupted release never leaves half a directory at the worker's path. The next pass finishes it. The branch `ws/<workerId>` stays with all commits, pushed or not, and `scripts/cleanup-worktrees.mjs` can retire it later. The run log records `worktree_released`.
- **Resuming** such a worker checks its branch out again at the same path. An existing directory without its own `.git` is refused, because Git commands there would reach the main checkout. `runs/<workerId>/worktree.lock` keeps a release and a resume apart, also between servers.

## 5. Non-Blocking AskUser Queue & Ownership

- `queue_ask_user` appends 1–4 questions (each requiring `context`, options without `Other`, first option `(Recommended)`) to `pending-questions.json` and returns immediately so the Orchestrator can keep coordinating unrelated tasks.
- For a PR wave without a `taskId`, each single-choice question can specify `mergeAction: { optionIndex: 0, repo: "org/repo", prNumbers: [178, 179] }`. The index is zero-based and each list contains 1–20 distinct positive integers. Once any question specifies an action, the entire card skips prose inference. Every question must authorize the same current repository through its designated option. Custom answers and mixed cards go to the Orchestrator. The server rechecks the stored choices and ordered targets before recording approval.
- Inbox persists ordinary answers through `app_answer_question` and buffers them for delivery via `app.sendMessage()` when the queue clears. Recognized delivery approvals go through `app_merge_and_verify`.
- `withdraw_ask_user` cancels stale questions; omitting `questionSetId` lists pending sets.

## 6. Lifecycle Hooks

- `hooks/track-workspace.mjs` handles SessionStart and PreInvocation discovery and mode reminders.
- `hooks/pre-tool-use.mjs`:
  - Immediately returns `{}` if no active workstream matches `conversationId` (zero impact on regular chats).
  - For active Orchestrator sessions, denies direct file edit tools (`write_file`, `edit_file`) targeting workspace source code outside `.workstream/`.
- `hooks/stop-check.mjs`:
  - Only continues for an active conversation with explicit `continuationActive=false`. Missing, null and other values return `{}`.
  - For the active task source, unacknowledged failures take priority even with running workers. Unacknowledged completions trigger a reminder only once no workers are running.

## 7. Hosts

For the current external CLI lifecycle across hosts, see the [multi-host design](MULTI-HOST-ARCHITECTURE.md), which supersedes the server-owned Antigravity worker description below.

Antigravity reads `plugin.json`, `mcp_config.json` and `hooks.json`. Claude Code reads `.claude-plugin/plugin.json`, which declares the MCP server inline and points to `claude-code/hooks.json`. Both load `skills/` and `agents/`. Both work on the same `.workstream/` in a project, so either can continue what the other began. `claude-code/mcp-server.mjs` and `claude-code/hook.mjs` set `WORKSTREAM_HOST`. `server/data-dir.ts` and `hooks/plugin-data.mjs` read it to select the Worker settings file and the native provider.

Codex Desktop 的本地 marketplace 位于 `codex/.agents/plugins/marketplace.json`，指向可整体复制的 `codex/harness-workstream/`。运行 `pnpm build:codex` 后，`scripts/build-codex-package.mjs` 将编译后的服务端、单文件 UI（小于 1 MiB）、共享 Hook、watcher 和已解引用的服务端生产依赖放入包内 `runtime/`。该目录不提交。已有构建时可用 `node scripts/build-codex-package.mjs --out <空目录>` 单独生成运行目录。

包根 `plugin.json` 和 `mcp.json` 分别声明展示信息、Hook 和 stdio 入口。`mcp/server.mjs` 跳过 Worker 进程，`hooks/adapter.mjs` 转译 SessionStart、PreToolUse 和 Stop。包内 `skills/workstream/SKILL.md` 要求显式传入真实仓库的绝对路径，避免将缓存工作目录当作项目。Codex 使用线程内 MCP App，保存项目设置时写入 `.workstream/profiles.codex.json`，仅派发外部 CLI Worker，通过包内 watcher 等待结果。

Grok Bot 桌面连接器使用独立的 [grok-bot/](../grok-bot/README.md)。`pnpm build:grok-bot` 与 Codex 共用 `scripts/lib/stage-runtime.mjs`，将服务端、小于 1 MiB 的单文件 UI、watcher 和解引用后的生产依赖放入不提交的 `grok-bot/runtime/`，不打包 Hook。`node scripts/build-grok-bot-package.mjs --print-connector-json` 输出含本机 Node 和入口绝对路径的单服务 JSON。

`grok-bot/mcp/server.mjs` 从自身位置加载服务，默认隐藏 `app_*` 工具。对话通过 `select_project` 选择一个真实仓库，绑定可跨对话共享。由 Grok Bot 编排时，项目内任一任务源有运行中、排队中或待复核的 Worker 都会阻止切仓和断开。外部 CLI 交付通过 30 秒一轮的 Shell 监听复核。Page 接入待真机验证。

The plugin manifests, `package.json` and the MCP server in `server/index.ts` share version `0.1.0`. The MCP App client in `ui/App.tsx` reports its own version, `0.2.0`. These versions alone cannot identify a running build.

Each `orchestrator_brief`, `orchestrator_steer` and `orchestrator_rework` in `events.jsonl` records the sending `host`, including rework on automatic retry. The transcript keeps that host on the corresponding round across takeovers. The web sidebar displays the Claude icon for `claude-code` and the Antigravity icon for `antigravity`, missing or unknown values. Direct user messages have no host. Older records and events from a process still running pre-upgrade code may lack `host`. The fallback icon does not identify the sender. Check the process start time against the installed build, let active workers finish before reloading the service, then verify a new event.

The project records the active host and conversation in `state.json` (`orchestratorHost`, `orchestratorConversationId`). Within the owning host, the last `open_workstream` with a conversation ID determines which session’s hooks run. Hooks check the active flag, conversation ID and host (a missing host on legacy state defaults to the current host). Planning and delegation tools check only the host via `requireOrchestrator` in `server/orchestrator.ts`. An older session on that host can still call them. Project claims, opening a conversation and takeovers use `WorkstreamStore.updateState` to read and update ownership under the same cross-process lock (`server/state-lock.ts`). The lock ends before the tool runs the delegated work.

When another host owns the project, those tools refuse the call and the local hooks stand down. Both sidebars name the host in charge and offer to continue here. That asks the conversation to call `take_over_workstream`, which returns what is under way. External workers can be resumed from either host. A native subagent belongs to the conversation that started it.

In GitHub mode the ID of a task follows its Issue (`server/task-label.ts`): `TASK-188` is Issue #188. An Issue of another repository has the ID `GH-<owner>-<repo>-<number>` and is shown as `owner/repo#12`. Until its Issue is open a task is a `DRAFT-N`. After sync, `server/renumber.ts` moves draft and legacy task directories and updates structured references. Plans move with their directories. Their text, transcripts and shared documents stay intact. Migration waits while a worker is running or pending and backs up changed records in `.workstream/renumbered/`. Issue titles carry no ID. The body holds the draft ID, by which an Issue is found again when its creation got no answer.

| Concern | Antigravity | Claude Code |
| --- | --- | --- |
| Worker settings in the project | `.workstream/profiles.json` | `.workstream/profiles.claude-code.json` |
| MCP server | `dist/server/index.js`, outlives conversations | `claude-code/mcp-server.mjs` loads the same file, one process per session |
| Project of a call without `workspaceRoot` | Host roots, then `active-context.json` | Only `WORKSTREAM_PROJECT_DIR`, which `claude-code/mcp-server.mjs` takes from the process's own `CLAUDE_PROJECT_DIR`. The manifest's value can name the folder of a spare session that Claude prepared ahead of time. If the folder is gone, the project that the session opened by name. Roots can name a session worktree, and `active-context.json` a session in another project |
| Session worktree | None | Belongs to the project of its main checkout, also when a call names it (`server/project-root.ts`), unless it has a workstream of its own |
| Hooks | `hooks/*.mjs` | `claude-code/hook.mjs` translates and runs the same scripts |
| Mode reminder | `PreInvocation` → `injectSteps` | `UserPromptSubmit` → `additionalContext` |
| Edit guard | `write_file`, `edit_file` | `Write`, `Edit`, `NotebookEdit`, not in subagents |
| Turn-end check | `continuationActive` → `continue` | `stop_hook_active` → `block` |
| Orchestrator ID | Conversation ID | Session ID, filled into `SKILL.md` by the host |
| External CLI process | Child of the server | Detached host can outlive the session (see [macOS fallback](#worker-hosts)) |
| Watcher | `run_command` task | Bash with `run_in_background`, which wakes the session on exit |
| Default provider | `antigravity`: its own subagents | `claude`: its own subagents |
| The other host | `claude` runs the Claude Code CLI | `antigravity` runs the Antigravity CLI, `agy` |
| Native subagent | `invoke_subagent` | Agent tool with `harness-workstream:ws-worker` |
| Sidebar | MCP App `aux_pane`, `ui/App.tsx` | Mod pane, `claude-code/sidebar/`. The server offers the page only without `WORKSTREAM_PROJECT_DIR`, which marks Claude Code |

In Claude Code the sidebar is a [mod](https://code.claude.com/docs/en/plugins/mods/overview): `claude-code/hooks.json` lists `sidebar/register.ts` under `modules`, and Claude Code loads the TypeScript as it stands, without a build. Its parts:

- `register.ts` is the only file that uses the mods API (`$`). It opens the pane on `/workstream-sidebar` and after `open_workstream`, and on a press of the launcher row. None of them costs a turn. While nothing draws the session yet, as in a new one of the desktop app, it opens no pane and decides on `session.attach`: a pane opened then stays open unseen. It polls every 3 seconds while the pane is open. A pane that opens without a press waits unseen while the window is narrow (`isPlaced: false`), so while it is not on screen `register.ts` draws a launcher row above the prompt, reads the snapshot every fifth beat for its counts, and reports the reason.
- `sidebar.ts` holds the state and actions, the counterpart of `ui/App.tsx`. It calls the same `app_*` tools and reaches Claude Code through the `Host` interface, so `tests/claude-sidebar.test.ts` runs it with a fake.
- `icons.ts` holds the icons as SVG text. Only the desktop app draws SVG and fills. A Box with a border gets 12px above and below there unless it sets its own padding. The terminal and VS Code get glyphs from `kit.ts`. Long groups show 100 rows at a time, because Claude Code refuses a tree past its size limits.
- On desktop, `brandSvg` masks a 1.65s SMIL sweep to the logo. Running workers show it in session tabs, the session header, the live reply, list and board chips, expanded tasks, the agents list and the wave popover. History and filter choices stay still. Reduced motion hides only the highlight. The desktop app still needs a playback check for SVG images.
- The desktop wave floats above the bottom edge outside sessions. `register.ts` passes `scroll.offset` and `scroll.bodyRows` to `waveDock` in `draw.ts`. If the host omits the window size, the dock falls back to the bottom of the content. In the desktop app the dock reaches its destination but can jitter and drop frames during scrolling. The pane fills at least the visible height and reserves 56px after the last item. The capsule and the popover above it each have their own shadow. The list fills the column by default. Claude Code accepts `stretch` on `alignItems` only and rejects the entire pane if it appears on `alignSelf`. The open wave counts in `Sidebar.floating` and yields to other menus. The terminal and VS Code keep the inline wave.
- The desktop and web take-over banners show the other host's logo and a raised button on the same neutral fill as the search field.
- In the desktop app every view takes its sizes from `SIZE` and `SPACE` in `kit.ts`, which are those of `ui/styles.css`: controls are 28px high in a toolbar and 24px on a page, rows 36px, settings 32px, blocks stand 8px apart and sections 16px (10px on Settings). `px`, `py` and `ph` turn pixels into the units of the app. Do not write a size into a view when `kit.ts` has one. A pane narrower than 46 cells drops the names of CLIs, and tabs that do not fit keep only their icon. The app rounds a border by 8px or 12px only. `soft` with `row`, `column` or `flatButton` gets 6px by cutting the fill with a see-through border of 2px (`clipped`), which hangs over the edge with a negative margin. Claude Code refuses such a margin inside a Button, so a filled tag in a button asks for a `round` or `plain` corner. The app highlights a button under the pointer with corners of 12px, so `flatButton` is larger than the clip around it and the highlight gets the corners of the fill. The open tab and the picked segment are no buttons. A card is a sheet with one faint line around it (`lifted`).
- On desktop the filter, tab and worker menus, pickers, mode help, mode confirmation and wave list use `floatingToggle` in `kit.ts`. It remembers whether the trigger was open when drawn. Both the trigger and `backdrop` close that drawing in either order. Each new overlay must participate in `Sidebar.floating` and `closeFloating`.
- A transparent desktop `Client` covers the pane, including the tabs and blank space below short pages. On left release `backdrop.ts` posts `dismiss` to the pane’s `ui.message` hook. A zero-width Button clips its label, a wide one paints a hover highlight, and the engine rejects absolute boxes inside buttons. The wave’s zero-height anchor lets clicks beside the capsule reach the backdrop. The app places absolute boxes and native pickers above it. Keep those out of the underlying page while a menu is open.
- `register.ts` closes overlays when desktop `Pane.props.isFocused` changes from true to false. This tracks keyboard focus. A click outside the pane can go undetected if the host reports no change. An absent `ui.focus` element may identify the pane's own close button. `ui.pointer` covers the bare app backdrop only.
- A field fills its row through `oneLine`, because the app gives only a field of several lines the whole width. The app draws a placeholder at 14px, so `hint` draws the words under the empty field instead and hides them while the field has the keyboard (`ui.focus`), since the app reports no text while an input method composes. The composer of a session is one line high and grows with the text up to six (`draftLines`). The grey fill of a field belongs to the app. The desktop composer uses the 12px round frame, 8px padding and 24px discs. The 12px corner radius makes each 24px square a circle. Its shadow disappears while a menu is open so it cannot cover the backdrop. The composer, menus and wave each use an inset round plate in `floated`. A 0.4-column blur spreads about 10px. The composer leaves 7px on each side and 11px below for it to fade before the pane clips it.
- The desktop session reserves space for the composer, including the processing pill and any error. A rounded opaque backing under the grey pill keeps conversation borders from showing through. While following the end, `dockComposer` anchors the card with `bottom: 0`, so it moves with the content as output arrives or the draft grows. Away from the end it uses the visible rows and offset. The page clips stale offsets after a shorter page replaces a long one. Without scroll metrics the composer stays in the normal flow.
- On every desktop page the tab strip, plus button and divider scroll naturally during a gesture. After 120ms of rest away from the top, `pinnedTabs` reserves the same height and places the strip at the visible top. The opaque pane color extends above the buttons to cover rounding of the reported offset. The open tab menu has its own clipped layer. List menus stay open while scrolling and can extend past the last row, so all merge methods and worker actions remain reachable. The session header, filters, search and view controls stay in the page. The terminal and VS Code retain their original tabs.
- Only a person's `ui.scroll` starts a gesture. It can arrive before or after the matching `ui.render`. During a gesture `paneRenderer` dismisses menus attached to floating controls, reuses the page content and clips the keyed field to zero height until `$.clock.after` reports 120ms of rest. The app can defer a tree replacement until input composition ends. Automatic following can change the render offset without a scroll event. A request to scroll to the end pins the card, as does scrolling down to the last row within rounding error. If a shorter page clamps the old offset from beyond its new end, the pane resumes following after the move.
- In `kit.ts`, `text` collapses whitespace in single-line ellipsis labels, including running workers’ activity, titles and paths. The app truncates each explicit line separately. Multiline text, Markdown and code retain their line breaks.
- The native session view reserves 40,000 characters for the transcript so the composer, tabs and toolbar fit within Claude Code's 100,000-character draw limit. `pageRange` in `session.ts` starts at the latest segment and works backward across rounds. It counts visible text after clipping, button labels, SVG sources, expanded steps, checks and files. Each folded desktop brief includes the SVG gradient source in its budget. Its preview allows an extra 21px line under the fade, with estimated space for headings and block gaps. A negative margin overlaps the last two lines without absolute positioning. The first line fades to the background and the last stays fully covered to hide clipped glyphs. Each reply header counts once per page. Previous and Next save the first and last visible keys in `Session.page` so incoming messages leave history in place. Returning to the latest page clears those keys.
- The other files draw one view each from plain element functions.

Rules, wording and translations that both sidebars need live in `ui/utils/` and `ui/i18n/translate.ts`. A mod loads only its own files by relative path, so no runtime dependency of `register.ts` may import a package, React or Node. A message to the Orchestrator waits until the conversation is idle, and may be refused after the user stops a turn. The sidebar therefore acknowledges a worker only once the turn has started, and keeps refused answers for "Send now". A mod always sees the locale `en-US`, so the server sends the language of the machine as `systemLocale`.

State belongs to the project on both hosts: tasks, settings, workers, Inbox and task source live in `.workstream/` there, and a session only looks at them. Claude Code has one server per session, so several servers work on one project at a time. Two consequences:

- Nothing about a project may live only in the memory of a server, worker processes included. See "Worker hosts" below.
- The global `profiles.json` holds the UI language and the template for projects without settings of their own. Each host has its own.

### Worker hosts

In Antigravity the server runs the worker CLIs itself. In Claude Code the server ends with its session. On macOS, a detached child reparented to PID 1 can still belong to Claude's application coalition and receive SIGTERM when Claude reopens. A separate coalition alone also leaves a risk. Dock unloads one-shot jobs attributed to Claude and terminates their main processes. So launchd runs only a short-lived `worker-relay.ts`, and the server waits for its job to disappear before dispatching work.

- `HostedWorkerRunner` uses `launchctl bootstrap gui/<uid> <plist>` with a label containing the worker ID and a fresh UUID. `RunAtLoad` and `LaunchOnlyOnce` start the relay once and remove its job on exit. There is no KeepAlive or login item. The plist and socket live only during startup in a short, private 0700 directory under `/tmp`.
- `ProcessType=Interactive` avoids default CPU and I/O throttling for user-requested work. `AbandonProcessGroup=true` prevents launchd from cleaning up remaining processes when the relay exits.
- The server matches the Unix socket's kernel peer PID (Darwin `LOCAL_PEERPID`, read via system Perl) against the relay's launchd job. It sends only the project path. The relay checks directory listing and temporary directory creation and removal. If macOS blocks access, the server can still cancel the job before a host exists.
- The relay starts a detached `worker-host.ts` with the connected socket on fd 3 and exits. The host signals readiness and waits. Only after `launchctl print` reports the job missing can the server send the request, so the relay cannot consume any part of it. The detached host owns `host.pid` and stays in the independent coalition with its CLI.
- The three-second startup limit includes job removal. On failure the server closes the socket and cancels its pending job. A host receiving EOF without a request exits without running a CLI. The fallback starts the same relay directly with fd 3, as on other platforms. On macOS this fallback still shares Claude's coalition.
- Only the selected socket receives the environment and worker request. The host restores the environment before loading the adapters. Interrupts during startup follow the request. Once dispatched, a disconnect never triggers a second launch. The host runs the same `WorkerRunner` for launch, transcript, handoff and retry, replies when the CLI starts and works independently of the server.

Processes of one project agree on a worker through its run directory:

- `host.pid` contains a dedicated host PID (with the worker ID in its arguments) or `server:<pid>` for Antigravity. The latter registration ends independently for each worker after the CLI and its output streams close.
- A stop sets the record to `interrupted`. The owner of the process looks every 500 ms, sends `SIGTERM`, and `SIGKILL` after 2.5 seconds.
- A message to a running worker writes `release`. The owner ends the CLI without calling the turn interrupted, and saves the last session ID. Only when the old host and CLI are gone does the new host start, so two CLIs never share a worktree.

The runner sets `WORKSTREAM_WORKER_ID` in every worker's environment. A `claude` worker loads the user's plugins, this one included, so with that variable the Claude Code hooks stay silent and the server exits without tools. `mcp-server.mjs` also removes the marks of the Orchestrator's session before workers inherit the environment.
