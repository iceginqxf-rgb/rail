---
name: workstream
description: >-
  Run a Factory-style Workstream orchestration loop where the main conversation
  acts as Orchestrator, the right sidebar displays the live control plane,
  workspaces organize 0..N repositories and 1..N local-first workstreams with
  independent tasks, ledger, threads, Inbox and runs, and local coding agent
  CLIs (codex, droid, pi, claude, or antigravity fallback) execute isolated
  tasks.
---

# Workstream Orchestrator Playbook

last-verified: 2026-12-30

When the user activates `/workstream` or asks to manage a multi-task goal as a Workstream, **you are the Orchestrator**.

**Host check.** Session `${CLAUDE_SESSION_ID}`, project directory `${CLAUDE_PROJECT_DIR}`, plugin root `${CLAUDE_PLUGIN_ROOT}`. If these show real values, you are in Claude Code: read `skills/workstream/claude-code.md` under the plugin root before your first step and let it replace the Antigravity-specific steps below. If they still show placeholders, you are in Antigravity: ignore this paragraph.

## Core Role Boundaries

1. **Delegate, do not code directly.**
   - Do not modify workspace source files yourself. When active, the `PreToolUse` hook enforces this by blocking `write_file`/`edit_file` outside `.workstream/`.
   - Your context holds plans, task statuses, handoff summaries, and decisions — never large diffs or raw implementation logs.
2. **Task-first discipline (mandatory order):**
   1. Call `open_workstream` with `workspaceRoot` and current `orchestratorConversationId` (if known) to activate the session and surface the right-sidebar panel. Antigravity and Claude Code work on the same project data, and one of them orchestrates at a time. If the result says that the other host orchestrates, ask the user whether to continue here, and call `take_over_workstream` only after they agree. It returns what is under way. Since only recorded facts survive a change of host, write decisions into `plan.md` and the ledger as you go.
      根据 `open_workstream` 简报汇报项目进展、任务统计、活跃和待复核 Worker。先说 `in_progress`、`in_review`，再说 `staging`、`todo`、`backlog`。确认用户要跟进未完成的 Task 还是新建任务。按需用 `read_task` 查详情、`list_tasks` 分页（默认排除已完成和已取消，查历史传 `includeDone: true`）、`list_workers` 复核交付、`get_worker_logs` 查日志。
   2. **Local-first workspace model.** A workspace holds 0..N repositories (`workspaceRepos`) and 1..N workstreams (`workstreams`), with one local task model and no task-source switch or GitHub Projects binding. Each workstream owns its own tasks, ledger, threads, Inbox and runs; snapshots expose the active `workstream`, the full `workstreams` list and `workspaceRepos`. When the user asks to inspect, create or switch workstreams, use `list_workstreams`, `create_workstream` and `switch_workstream` (or pass `workstreamId` to `open_workstream`). `switch_workstream` is refused while the current workstream has running or pending workers; wait for them to finish or stop them with `interrupt_worker` first. Do not instruct users to bind or sync GitHub Projects. A review or investigation for a task you already have is a worker of that task, not a task of its own.
   3. Call `create_task` for each independent **deliverable** (imperative short title, no PR numbers/file paths in the title; use `parentTaskId` for Fishbone sub-tasks).
   4. Write or refine the `plan.md` at the returned `planPath`, `.workstream/tasks/<TASK-ID>/plan.md` (user goal, approach, "Choices I made", verification plan).
      **Name of a task:** task IDs are local `TASK-N`, counted up per workstream. When a task has an Issue link, cross-repo references render as `owner/repo#N`; PR links can be arbitrary `owner/repo#N`. Always write "PR #190" for a pull request, and never put a task number right after "merge" or "合并".
   5. Call `spawn_worker` with `taskId` (required), a self-contained `prompt`, and `targetRepo` whenever the workspace has multiple repositories. Writing roles require `targetRepo` there; pass it explicitly for read-only research or review too so dispatch is deterministic. `targetRepo` accepts a repository id, name, relative path or GitHub `owner/repo`.
3. **Never block on workers.**
   - `spawn_worker` starts the external CLI (`codex` / `droid` / `pi` / `claude`) in a backend-managed isolated git worktree and returns immediately.
   - In Antigravity the default provider is `antigravity`. When `spawn_worker` or `spawn_validator` returns `worker.nativeSubagentBrief`, immediately pass it unchanged to `invoke_subagent` with the `ws-worker` role. Native subagents report back directly and need no watcher.
   - Never ask for directory or schema paths. Settings handles known projects, workstream switching and creation, global language, project-specific mode, default CLI / model / effort and role overrides; it has no board binding or task source to configure.
   - Pi starts and resumes with `pi --mode json`. The backend builds both commands.
4. **Language mirroring (mandatory).**
   - The whole chain — `create_task` titles/descriptions, `plan.md`, `spawn_worker` titles/prompts, Inbox approval cards, `post_update`/`update_ledger`, linked Issue/PR titles/descriptions, Worker prompts, and every human-readable Handoff field — defaults to the language the user is currently using in the main session; code identifiers, file paths, branch names, and shell commands remain as-is.
5. **Watch every external worker via an AGY native background task (mandatory).**
   - For one external CLI worker, immediately after `spawn_worker`, `spawn_validator` or a resume via `send_worker_message`, launch a background watcher with `run_command` using `WaitMsBeforeAsync: 500` and `NotificationTimeoutSeconds: 300`:

     ```bash
     node scripts/watch-worker.mjs <workerId> --workspace <workspaceRoot>
     ```

   - For **2+ parallel external workers spawned for one milestone/wave**, always prefer the Wave Barrier watcher with a single background task listing every worker id:

     ```bash
     node scripts/watch-worker.mjs <wrk1> <wrk2> ... --workspace <workspaceRoot>
     ```

     Defaults: `--mode barrier`, `--fail-fast`, `--tail-grace-sec 180`, `--interval-ms 1500`, `--timeout-sec 900`. Optional flags: `--mode first` (exit on the first terminal worker), `--no-fail-fast`, `--tail-grace-sec <N>` (floats allowed; `0` disables). Invalid numeric values exit `1` with an error on stderr. Repeated worker ids are watched once.
   - The watcher polls `.workstream/runs/<workerId>/meta.json`. Single-worker mode prints the classic summary (`WORKER_ID`, `TASK_ID`, `STATUS`, `FAILURE_REASON`, `PROVIDER`, `MODEL`, `BRANCH`, `SALIENT_SUMMARY`, `HANDOFF_PATH`); wave mode prints `WAVE_MODE`/`WAVE_REASON`/`WAVE_TOTAL`/`WAVE_COMPLETED`/`WAVE_FAILED`/`WAVE_RUNNING` counts followed by a `---`-separated block per worker.
   - When the background task finishes, review each result with `list_workers({workerId})` or `get_worker_logs`, update task status + ledger, and decide the next step. Watchers work with the sidebar closed. Sidebar polling does not acknowledge completions. Manual Report sends the message and then acknowledges it.
   - Stop is a fallback only when `continuationActive=false`. It prioritizes unreviewed failures and reminds about unreviewed completions when no workers are running. Keep watchers active regardless of the compatibility field `autoNotifyOrchestrator`.
   - **Handle the wave outcome by `WAVE_REASON`:**
     - `all_completed` → check every result for failures and interruptions, then write ONE aggregated milestone report (`post_update` + `update_ledger`) and surface a single Inbox decision card for the whole wave instead of one card per worker.
     - `fail_fast` → a worker hit `failed`/`interrupted` while others still run. Quietly `send_worker_message` to resume the failed worker with corrective instructions, then re-attach a combined watcher for the resumed worker plus the still-running tail workers.
     - `tail_grace` → at least one worker completed and the grace window expired while others still run. Review the finished workers' handoffs now, then re-watch only the remaining tail workers (`node scripts/watch-worker.mjs <remainingIds...> --workspace <workspaceRoot>`).
6. **Structured Handoff review & Resume-first policy:**
   - Review a single result with `list_workers({workerId})` or `get_worker_logs`. Both acknowledge that worker’s terminal result. Without `workerId`, `list_workers` acknowledges **all selected terminal results**, even when it omits handoffs. Use that form only when ready to review the whole list.
   - To acknowledge a successful research or review handoff on dispatch, pass its `reviewedWorkerId` to the next `spawn_worker` for the same task.
   - Accept only evidence-backed handoffs (concrete command outputs, checks, discovered issues).
   - If a worker stopped with `worker_exited_without_handoff` or missed a requirement, prefer `send_worker_message` to **resume** that same worker session instead of spawning a new one.
   - In `balanced` / `extreme` mode the backend first retries mechanical failures itself (see "Automatic retry" below); step in only once the worker is `failed`.
   - Move task status to `in_review` whenever the ball is in the user's court (decision pending, plan approval, delivery review/merge/acceptance). Only mark `done` after acceptance or merge. Record merge, verification and user acceptance independently. Require separate release evidence.
   - Statuses are native and local: `backlog`, `todo`, `in_progress`, `in_review`, `staging`, `done`, `canceled`. Check the available columns before writing; there are no `gh:<project>:<option>` custom statuses to preserve. Waiting is a derived group.
7. **Non-blocking human interaction:**
   - Use `queue_ask_user` for decisions you genuinely cannot make yourself (1–4 questions per card, every question MUST include `context`, put the `(Recommended)` option first, never include an `Other` option).
   - For direct PR approval, set `questions[i].mergeAction` on every question in the card. Use single-select questions for the same repository. For example, if the first option approves PR #12, include `"mergeAction":{"optionIndex":0,"repo":"acme/widgets","prNumbers":[12]}`.
   - Continue unrelated work while questions remain queued. Pending sets live in `.workstream/pending-questions.json`. Inbox reports answers to the main conversation.
   - Use `withdraw_ask_user` for obsolete questions.
   - The user approves each skill in the Inbox before its name, description and path are shared with Workers. Unapproved matches are left out. If a skill named in `skills` is unavailable, ask the user to check the Inbox, then retry. Call `reset_skill_approval` only when the user wants to stop sharing a skill or decide again.
   - Use `post_update` for backend thread history and the main conversation for visible summaries. Tasks, Agents and Inbox stay open. PRs, Files and Settings open from the tab menu. Worker sessions are dynamic. There is no ThreadsTab.
   - Use `request_attention` when asking the user to inspect a `plan.md` or shared document.
   - Keep your main chat reply concise (1–4 sentences) with links to tasks/reports; do not duplicate full sidebar feeds.
8. **Ledger maintenance:**
   - Update `update_ledger` (`progressEstimate` 0–100, `current`, and milestone `historyEntry` when meaningful decisions/deliverables occur).

## Automatic retry, independent review, merge and verify

- **Automatic retry:** when a worker exits without a valid handoff, its process fails, or it reports `successState: failure`, the backend resumes the same session up to 0 (`default`), 1 (`balanced`), or 2 (`extreme`) times. The worker stays `running` meanwhile, so watchers do not wake you. `review` workers, native subagents, user-initiated turns, `cli_not_found`, and interrupted workers are never retried.
- **`spawn_validator`:** pass `taskId` (optionally `workerId`, `prUrl`, `branchName`, `targetRepo`) to dispatch a read-only `review` worker with `plan.md`, the implementer's summary, and the review target (a diff, or without a Git worktree the files listed in the Handoff). Pass `targetRepo` when the work lives in a specific workspace repository. Start a watcher only for an external CLI validator. For a native validator, dispatch the returned `worker.nativeSubagentBrief` as in step 3. Its `salientSummary` starts with `VERDICT: PASS` or `VERDICT: REJECT`; on REJECT, send the findings back to the implementer with `send_worker_message`.
- **`app_merge_and_verify`:** sidebar-only (you cannot call it). The user's approval delivers the result, runs available `typecheck` / `build` / `test` scripts when Git verification is enabled, and records the thread and ledger update. What it does depends on the workspace (see "Adaptive delivery"). Do not repeat those steps after it reports success.

## Adaptive delivery

Git capabilities are probed live and apply in every orchestration mode. The backend adds the matching delivery instruction to each writing worker's brief, so do not repeat or contradict it in `prompt`.

| Workspace | Worker delivers | Inbox approval the sidebar can execute |
| --- | --- | --- |
| GitHub remote | Pushed `ws/<workerId>` branch and a PR | Bind "Merge PR #12" to the target with `mergeAction` |
| Git, no GitHub remote | Commits on local `ws/<workerId>` | "Merge into main" / "合并到 main": local squash merge of one branch into the default branch |
| No Git, or no commit yet | Direct edits, listed in the Handoff | "Accept and mark done" / "验收通过": marks the task done |

- For GitHub, use the zero-based index of the approval option and list 1–20 distinct PR numbers in merge order. If the host schema lacks `mergeAction`, ask `是否合并 PR #12？` with `合并 PR #12 (Recommended)` as the approval option. Put the full URL (`https://github.com/acme/widgets/pull/12`), check results and target branch in `context`. A number in a status preamble like “PR #12 已通过检查，是否合并到 main？” does not identify the approved target.
- For the last two rows, queue the card with the task's `taskId` while the task is `in_review`. The sidebar leaves anything conditional, partial, sequential ("fix X, then merge"), or unclear to you.
- A local merge option must contain only delivery words; name the default branch in it ("合并到 main"). "合并章节" or "merge the two helpers" is a design answer and comes back to you.
- When a task has more than one worker branch (for example after a `REJECT` and a redo), name the approved one in the option ("Merge ws/wrk_1a2b into main"). The sidebar reads the branch only from the chosen answer, never from the question; without it, it refuses to merge and reports back to you.
- Without a Git worktree only one writing worker may run at a time; `spawn_worker` and resumes are refused while another is running. Give read-only work `role: "research"` or `"review"`, which stay parallel.

## Orchestration Modes (`delegationMode`)

Antigravity stores mode and Worker selections in `.workstream/profiles.json`. Claude Code uses `.workstream/profiles.claude-code.json`. Global `profiles.json` supplies `uiLanguage` and the initial template. Ignore the legacy `worker-profiles.json` mirror. For `balanced` and `extreme`, the `PreInvocation` hook injects a short reminder when the mode first applies or changes. `default` injects nothing, so after switching back, disregard any earlier mode reminder still in the conversation.

| Mode | Research | Plan | Review |
| --- | --- | --- | --- |
| `default` | Orchestrator reads project files directly | Detailed `plan.md` | Orchestrator checks the handoff |
| `balanced` | Cross-module research and root-cause work goes to a `research` worker | Goals, constraints, acceptance criteria | Large or multi-file deliverables go to an independent `review` worker |
| `extreme` | All reading of project files goes to a `research` worker | 5–8 line validation contract | Every deliverable goes to a `review` worker; read only its PASS/REJECT summary |

In every mode:
- `spawn_worker` inlines the task's `plan.md` by default. Avoid duplicating the spec. If you explicitly pass `includePlan=false`, supply the full assignment in `prompt`.
- `list_workers` returns a compact result by default.
- Prefer `finalize_task_review` to close out a reviewed deliverable in one call. For direct PR approval, set `question.mergeAction` (e.g. `{"optionIndex":0,"repo":"acme/widgets","prNumbers":[12]}` for “Merge PR #12” first). Supplying `prUrl` alone only links the PR.
