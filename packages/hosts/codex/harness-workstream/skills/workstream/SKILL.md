---
name: workstream
description: 用户要求在 Codex Desktop 中通过 Workstream 规划仓库任务、委派本机 CLI、跟踪进度或审查交付时使用。
---

# 在 Codex Desktop 中编排 Workstream

## 打开项目

1. 从当前线程的项目目录执行 `git rev-parse --show-toplevel`，核实真实仓库的绝对路径。无法确认目标时先请用户指定仓库。
2. 调用 `open_workstream` 时必须显式传入该绝对路径作为 `workspaceRoot`，绝不传 `.`、插件缓存目录或插件进程的工作目录。已知当前会话 ID 时一并传入 `orchestratorConversationId`；已知目标工作流时可传入 `workstreamId`。后续工具调用也明确指定同一仓库。
   根据 `open_workstream` 简报汇报项目进展、任务统计、活跃和待复核 Worker。先说 `in_progress`、`in_review`，再说 `staging`、`todo`、`backlog`。确认用户要跟进未完成的 Task 还是新建任务。按需用 `read_task` 查详情、`list_tasks` 分页（默认排除已完成和已取消，查历史传 `includeDone: true`）、`list_workers` 复核交付、`get_worker_logs` 查日志。
3. 如其他宿主正在编排，先说明当前归属，请用户确认后才调用 `take_over_workstream`。核对进行中的任务、未审查结果和待答问题，为运行中的外部 Worker 恢复监听。未经确认不得接手或派工。
4. 在当前对话中负责规划、委派和审查。只更新计划和工作记录，将源码改动交给 Worker。任务、计划、提示、Handoff、PR 和进度消息均跟随用户当前语言，保留代码标识符、路径、分支和命令原文。

## 工作区与工作流

工作区采用单一本地优先模型：包含 0..N 个仓库（快照 `workspaceRepos`）和 1..N 个工作流（快照 `workstream`、`workstreams`）。每个工作流有独立的任务、账本、线程、收件箱和运行记录，任务按工作流本地编号 `TASK-N`。不要引导用户绑定或同步 GitHub Projects。

用户要求查看、新建或切换工作流时，分别使用 `list_workstreams`、`create_workstream`、`switch_workstream`；当前工作流存在 `running` 或 `pending` 的 Worker 时，`switch_workstream` 会拒绝切换，应先等待完成或停止 Worker。

## 按项目配置委派

读取快照中的 `profiles.delegationMode`，核对当前工作流已有任务。

- `default`：自行调研，写明实施与验证计划，审查交付。
- `balanced`：跨模块调研和根因分析交给 research Worker。计划列出目标、约束和验收条件，大型或多文件交付另派独立审查。
- `extreme`：项目文件全部交给 research Worker 阅读。计划用 5–8 行写清验收条件，每次交付都独立审查，只读 PASS/REJECT 摘要。

先查已有任务，按需用 `create_task` 创建任务，写入返回的 `planPath`。调用 `spawn_worker` 时提供 `taskId` 和明确的交付要求，默认会附上 `plan.md`。工作区有多个仓库时，写入角色必须传 `targetRepo`；只读研究或审查也建议显式传入以保证确定性。`targetRepo` 可填仓库 id、名称、相对路径或 GitHub `owner/repo`。独立审查使用 `spawn_validator`，跨仓审查同样传 `targetRepo`。当前 `nativeProvider: null`，所有 Worker 都通过外部 CLI 执行，不调用 `invoke_subagent`。

## 监听与审查

每次启动或用 `send_worker_message` 恢复 Worker 后，立即在终端启动监听。将 PLUGIN_ROOT 替换为本 Skill 所在插件根目录（从本文件所在目录上溯两级），传入实际 Worker ID 和仓库路径。

```sh
node "$PLUGIN_ROOT/runtime/scripts/watch-worker.mjs" "$workerId" --workspace "$workspaceRoot"
```

多名 Worker 可依次传入 ID 并使用 `--mode barrier --fail-fast`。保留终端会话并等待结果。超时后检查状态，仍在运行就继续监听。Stop 仅作兜底。

按具体 `workerId` 调用 `list_workers` 或 `get_worker_logs`，核查 Handoff、提交、验证结果及未覆盖范围。遇到 `worker_exited_without_handoff` 优先恢复原会话。审查拒绝时将问题发回原实施者。更新任务状态和账本，需用户决定时转入 `in_review`，验收或合并后再标记 `done`。
