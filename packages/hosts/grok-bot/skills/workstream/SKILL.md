---
name: workstream
description: 用户要求在 Grok Bot 桌面版对话中用 Workstream 选择工作区、管理多个仓库与工作流、规划任务、委派本机 CLI 或复核交付时使用。
---

# 在 Grok Bot 对话中编排 Workstream

## 选仓、工作流和接手

1. 用 `open_workstream` 查看当前工作区、工作流和任务概况。多个对话可能共用同一选择，重连后先核对工作区。向用户确认不明确的目标；Git 仓库用 `git -C "$ROOT" rev-parse --show-toplevel` 核实路径，也支持零仓库工作区和多仓父目录。调用 `select_project` 必须传入工作区根目录的绝对路径 `workspaceRoot`，不能用 `.`、连接器目录或 Shell 工作目录代替。
2. 选择不会初始化或接手项目。调用 `open_workstream` 时显式传入选中的 `workspaceRoot`，后续操作沿用同一路径；需要打开指定工作流时可传 `workstreamId`。切换或 `disconnect_project` 时用最近的 `pickerState.bindingVersion` 作为 `expectedVersion`。版本冲突时刷新并重新核对目标。
   根据 `open_workstream` 简报汇报项目进展、任务统计、活跃和待复核 Worker。先说 `in_progress`、`in_review`，再说 `staging`、`todo`、`backlog`。确认用户要跟进未完成的 Task 还是新建任务。按需用 `read_task` 查详情、`list_tasks` 分页（默认排除已完成和已取消，查历史传 `includeDone: true`）、`list_workers` 复核交付、`get_worker_logs` 查日志。
   工作区采用单一本地优先模型：包含 0..N 个仓库（快照 `workspaceRepos`）和 1..N 个工作流（快照 `workstream`、`workstreams`）；每个工作流有独立任务、账本、线程、收件箱和运行记录，任务按工作流本地编号 `TASK-N`。不存在双任务源或隐藏源，也不要引导用户绑定或同步 GitHub Projects。用 `list_workstreams` 查看、`create_workstream` 新建、`switch_workstream` 切换；桌面侧栏也可切换和新建工作流。
3. 若其他宿主正在编排，先告知用户当前归属，只读查看。调用 `take_over_workstream` 前必须先征得用户确认。接手后核对任务、待答问题和未复核交付，为仍在运行的外部 Worker 恢复监听。
4. Grok Bot 负责当前有效项目时，阶段锁按操作区分统计范围：
   - 切换工作区（`select_project` 选新根目录或 `disconnect_project` 断开）在 picker 模式下汇总**整个工作区所有工作流**的 Worker；只要存在 `running`、`pending`，或已有结果但未通知/未归档的待复核 Worker，就禁止切仓和断开。
   - `switch_workstream` 只检查即将离开的当前活动工作流，并在该流存在 `running` 或 `pending` 的 Worker 时拒绝切换；已完成但尚未复核的结果不会阻止切换。在对话中调用 `switch_workstream`（按 id 或名称），被拒绝就先等待完成或停止 Worker。
   不要为切仓中断任务或跳过复核，复核后再刷新锁状态。

## 规划和委派

按 `profiles.delegationMode` 核对当前工作流已有任务。按需用 `create_task` 创建任务，将目标、约束和验收命令写入返回的 `planPath`。用 `spawn_worker` 指定 `taskId` 和交付要求，默认附上计划；工作区有多个仓库（`workspaceRepos`）时，写入角色必须传 `targetRepo`，只读研究或审查也建议显式传入以保证确定性（仓库 id、名称、相对路径或 GitHub `owner/repo`）。需要独立审查时用 `spawn_validator`，跨仓审查同样传 `targetRepo`。当前 `nativeProvider: null`，仅派发已配置的外部 CLI，不调用 `invoke_subagent`，不用 Grok CLI 作 Worker。

## 在同一轮等待和复核

每次启动或用 `send_worker_message` 恢复 Worker 后，立即通过桌面 Shell 短时等待（`wait`）。从连接器的 `command` 取 Node 绝对路径作为 `NODE`，从 `args[0]` 所在的 `mcp/` 上溯一级得到 `PACKAGE`。填入实际 Worker ID 和所选根目录，每轮只执行一次，避免超过 60 秒 MCP 超时。

```sh
"$NODE" "$PACKAGE/runtime/scripts/watch-worker.mjs" "$WORKER" --workspace "$ROOT" --timeout-sec 30
```

- 多人并行时连续传入多个 ID，加 `--mode barrier --fail-fast`。退出码 2 表示本轮超时，检查状态，仍在运行就再等一轮。
- 退出码 0 只代表到达监听条件。按具体 `workerId` 调用 `list_workers`，必要时用 `get_worker_logs`，逐项复核 Handoff、提交、验证证据和遗留风险。继续监听未结束者。遇到 `worker_exited_without_handoff` 优先恢复原会话。
- 退出码 1 检查参数和仓库路径，3 核查进程异常退出。Shell 被拒绝或不能续等时，在对话说明限制并手动查询进度，不承诺后台自动唤醒。

在当前对话汇报仓库、工作流、任务、复核结论和待决事项。其他宿主侧栏可查看同仓进度，手动 Report 后请用户将内容转回本对话。无需等待 Page 或侧栏通知。遵守语言镜像，计划、提示、Handoff、PR 和汇报跟随用户当前语言，代码标识符、路径、分支名和命令保持原样。
