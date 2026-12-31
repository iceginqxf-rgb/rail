# ADR 001 共享任务状态的跨端边界

已采纳

last-verified: 2026-12-28

## 背景

原生任务、Projects v2、服务端校验和侧栏筛选需对同一列给出相同解释。看板允许重名、改名、未设置和自定义列，仅按标签反推会丢失选项身份。

## 决策

保留 `server/task-status.ts` 作为浏览器和 Node 共享的纯模块。由它提供 `TaskStatus`、`STANDARD_STATUSES`、双向映射、`projectStatus`、`statusIndex`、`statusColumns`、`isCurrentStatus` 和终态判断。调用者传入列目录与任务数据。模块及其传递依赖禁止使用 Node 内置模块、文件系统、环境变量、网络、存储、GitHub 客户端和 UI 运行时。

七个标准键为 `backlog`、`todo`、`in_progress`、`in_review`、`staging`、`done`、`canceled`。优先匹配唯一的规范拼写。其余自定义或歧义选项保留 URI 编码的 `gh:<project>:<option>`。空选项表示未设置，未设置及缺失列只读。`Waiting` 由 Worker 和问题记录派生。避免在 UI 复制映射或从同步客户端导入映射。

## 后果与验证

服务端的 schemas、types、storage 和 GitHub 同步直接复用该文件。UI 的 TasksTab、AgentsTab 和 task-filter 运行时导入，`ui/types.ts` 只导入类型。目录名不赋予 UI 访问其他后端模块的权限。

改动后执行 `pnpm typecheck`、`pnpm build` 和 `pnpm test`。重点检查 `tests/project-status.test.ts` 的歧义、编码和只读列，`tests/task-filter.test.ts` 的筛选，以及 `tests/ui-sidebar.test.ts` 的侧栏行为。若将来移动共享文件，复核 `tsconfig.server.json` 的编译根和包含范围、所有导入及单文件产物，保持 `dist/server/index.js` 入口可用。
