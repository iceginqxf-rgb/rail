# 工程流程与治理基线

last-verified: 2026-12-31

本页约定仓库如何交付和复核。运行时配置见[架构说明](ARCHITECTURE.md)，开发护栏见 [AGENTS.md](../AGENTS.md)。

提交 PR 时请复制[全栈开发约束](DEVELOPMENT-STANDARDS.md)第六章的验收清单，附上各宿主的验证证据。

## 真源、角色与项目例外

- 用户确定目标、验收范围和发布授权。Orchestrator 在 `.workstream/tasks/<taskId>/plan.md` 写边界、取舍和可复现验收条件。Worker 负责变更、测试和交接，审查者核对实际 diff 与消费者，维护者核准合并、例外和治理记录。
- 私有任务按 `TASK-N` 递增。GitHub 任务在创建 Issue 前使用 `DRAFT-N`。绑定仓库的 Issue #188 对应 `TASK-188`，跨仓 Issue 使用 `GH-<owner>-<repo>-<number>`，显示为 `owner/repo#number`。目标目录已占用时可能改用 `GH-<number>`。同步后按当前任务 ID 查找计划，编号迁移规则见[双宿主说明](ARCHITECTURE.md#7-hosts)。
- 以当前任务源的 `task.json` 及关联计划追踪执行。原生任务不创建 Issue。绑定 Projects v2 后，按 Issue 和看板选项 ID 对账，插件创建的 Issue 标题不带编号。切换源保留原记录，禁止跨源复用任务或 Worker。
- 本仓 PR 基于 `main`。后端按 Worker 创建 `ws/<workerId>`，可由 `runs/<workerId>/meta.json` 回查任务、分支和基线。一个任务可能有多次尝试，PR 写明任务号、实际分支、提交和关联 Issue，合并前复核获准的 head。保留自动分支名与任务前缀，提交主题可直接描述交付结果，兼容既有非 Conventional Commits 历史。
- 入口保留 `README.md`、`AGENTS.md` 和兼容路径 `docs/ARCHITECTURE.md`。`skills/workstream/`、`rules/AGENTS.md`、`agents/ws-worker.md`、`.claude-plugin/`、`claude-code/` 是宿主运行资产，按原位置和文件名维护。稳定产品需求、定稿研究、运维手册按需放入 `docs/prd/`、`docs/research/`、`docs/ops/`。架构决策使用三位序号，定稿研究、决策和日期治理报告以新增记录追溯变化。
- `BACKLOG.md`、`docs/handoff/` 和 `.workstream/` 留在本地。PR 仅引用脱敏结论，避免粘贴个人路径、内部网络配置、凭据和原始日志。

## 合并前门禁

[CI](../../../.github/workflows/workstream.yml) 默认采用 Profile B，在目标为 `main` 的 PR 和 `main` 推送上运行，包含纯文档改动，也支持手动触发。同一 PR 的新运行会取消旧运行。每次作业限时 20 分钟，仓库权限仅为 `contents: read`。升级 Action 时用 GitHub API 或 `git ls-remote` 核实实际提交，注解标签取解引用后的提交。固定完整 40 位 SHA。

默认使用 GitHub 托管的 `ubuntu-latest`。私有仓库可将 Actions 仓库变量 `WORKSTREAM_CI_RUNNER_LABELS` 设为匹配已登记 Linux x64 自托管执行器的非空 JSON 字符串数组。仅私有仓库的同仓 PR、推送和手动运行读取该配置。公开仓库、来自 fork 的 PR、变量未设置或为空时都回退到 `ubuntu-latest`。无效 JSON 会导致解析失败，标签不匹配会使作业排队。

启用前须确认同仓分支作者和手动运行者均可信，作业会执行分支代码和依赖脚本。使用隔离的执行器，禁止将实际标签或机器配置写入仓库。复核实跑时按 PR 最新提交定位运行，核对 `gates` 的执行器 ID 与登记记录、步骤日志及最终结论。

门禁使用 Node 22 和 pnpm 12.31.0。CI 依次探测 `CHROME_BIN`、系统 `google-chrome` 和 `$RUNNER_TOOL_CACHE/setup-chrome/chrome/*/x64/chrome`。仅在没有可用浏览器时才在线安装 Chrome for Testing 到作业临时目录。通过 `--version` 验证后，工作流将 `CHROME_BIN` 写入 `GITHUB_ENV` 供全量测试使用。宽表格回归依赖汉字字宽，Linux 缺少简体中文字体时，CI 为当前作业提供 Noto Sans SC。

以下为已有 Chrome 和中文字体时的本地复核命令。

```bash
pnpm install --frozen-lockfile
pnpm typecheck:workstream
pnpm build:workstream
CHROME_BIN="$(command -v google-chrome)"
export CHROME_BIN
pnpm test:workstream
```

本地可将 `CHROME_BIN` 指向已安装的 Chrome。确认变量非空，测试输出应包含 Settings 明暗主题与切换项目、会话间距与表格链接两项浏览器用例。未设置变量时这些用例不会注册。随后按工作流检查 `plugin.json` 顶层键全部位于开发护栏白名单内，且 `packages/ui/dist/` 只有普通文件 `index.html`，大小大于零且严格小于 1 MiB。工作流提供检查结果，强制阻止合并还需维护者在仓库规则中设为必需检查。合并后的可选验证和 `doctor.mjs` 诊断不能替代这些门禁。

## 设置和唤醒

Settings 支持选择已知项目、任务源与 GitHub 绑定。Antigravity 用 `.workstream/profiles.json`，Claude Code 用 `.workstream/profiles.claude-code.json`，分别保存编排模式、默认 CLI / 模型 / 思考强度与角色覆盖。各宿主插件数据目录的 `profiles.json` 提供全局语言和初始模板。旧 `worker-profiles.json` 不参与读取。所有目录由后端管理。

外部 CLI 每次派发或恢复后，Orchestrator 立即启动 `scripts/watch-worker.mjs`，同波多名 Worker 共用 barrier。收到后台任务通知后逐一核对状态、日志和交接，确认已审的 Worker，继续跟踪未结束者。遇到 `worker_exited_without_handoff` 优先恢复原会话。Stop 只在活动会话且 `continuationActive=false` 时兜底，先提醒未审失败，当前源无运行中 Worker 后提醒未审完成。侧栏轮询不自动确认结果，Report 可手动回报。`autoNotifyOrchestrator` 仅兼容读写，不能关闭上述链路。

## 三层完成证据

| 层次 | 记录责任与最小证据 |
| --- | --- |
| 工程交付 | Worker 附变更范围、提交、PR、门禁命令、退出码和结果。维护者单列合并状态、实际合并提交、合并后验证结果或跳过原因，核对工作树清理与保留项。 |
| 产品验收 | Orchestrator 对照计划逐项列出场景、结果、未覆盖项和用户决定。需用户确认时保留待审状态，不能用 CI 代替确认。 |
| 发布 | 发布负责人记录授权、版本或制品、目标环境、时间、冒烟验证和回滚点。未发布或不适用时明确注明。 |

`done` 只记录任务结束。合并、验证、用户验收和发布各自留证，任何一项都不能推断其余项。

## 独立审查范围

按[多宿主设计](MULTI-HOST-ARCHITECTURE.md)复核真实用户路径，重点检查单项目串行接手、多项目隔离、既有功能回归、审批与安全底线，以及前后端和宿主间的契约一致性。阻塞项写明触发条件、影响及复现步骤或契约依据。脱离实际使用场景的毫秒级双宿主对抗探针本身不列为阻塞项。若发现越权、审批重放或数据丢失，仍按实际风险处理。

## 复核节奏

每个 PR 声明新增、修改、删除及受影响的消费者，更新[模块注册表](architecture/module-registry.md)、相关入口和核验日期。里程碑收尾、发布前以及 CLI 或门禁变化后，维护者复跑门禁，检查新增依赖环、未登记的跨层引用、文档漂移和清理风险。对比同一口径的基线与当前提交，记录偏差、责任人和回归入口。阻断项立即跟进，其余发现按交付物进入任务队列。
