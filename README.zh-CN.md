<p align="center">
  <img src="./apps/desktop/resources/icon.png" width="96" height="96" alt="Rail" />
</p>

<h1 align="center">Rail</h1>

<p align="center">
  <strong>衔接人与 Agent 的中间工具 —— 让每一次 Agent 长程项目都进入开发心流。</strong>
</p>

<p align="center">
  <a href="./README.md">English</a> · <a href="./README.zh-CN.md">简体中文</a> · <a href="./LICENSE">MIT License</a>
</p>

<p align="center">
  <img src="./docs/screenshots/list-view.png" alt="Rail — 列表视图、鱼骨子任务树与项目右侧概览栏" width="100%" />
</p>

---

## 为什么做 Rail？

今天的 Coding Agent（Claude Code、Amp、Codex、Cursor 等）已经很擅长把拆解清晰的 Issue 推进成 PR 与代码提交，而 **GitHub Issues & Projects v2** 天然承载着人和 Agent 共同认可的项目真相。

但在真正运行跨天、上百个子任务的长程 Agent 项目时，浏览器里的 GitHub 看板往往太重、太慢、太容易打断节奏。**Rail** 的定位就是坐在人与 Agent 之间的轻量本地工作台：
- 以接近 Linear 的响应速度和信息密度，快速审查 Agent 完成度、批改状态、调整优先级与分派归属。
- 本地优先的 SQLite 缓存 + Outbox 异步回写队列，所有点选零卡顿。
- 一键切换 **`430px` 窄栏伴随宽度 + 窗口置顶（Always-on-Top）**，紧贴终端或编辑器，让长程 Agent 协作始终保持在心流里。

---

## 界面预览

### 关联 PR 审查与一键合并

<table>
  <tr>
    <td width="50%" align="center">
      <img src="./docs/screenshots/issue-merge-pr.png" alt="关联 PR 一键合并（Merge / Squash / Rebase）、CI 状态与 Activity 时间线" width="100%" />
      <br />
      <sub>Issue 详情页直出关联 PR：<code>Merge / Squash / Rebase</code> 下拉合并、CI 检查状态与 Activity 时间线</sub>
    </td>
    <td width="50%" align="center">
      <img src="./docs/screenshots/issue-draft-pr.png" alt="Draft PR 一键 Ready for review 与 Markdown 评论卡片" width="100%" />
      <br />
      <sub>Draft PR 一键点击 <code>Ready for review</code>，支持丰富 Markdown 验收清单与评论卡片</sub>
    </td>
  </tr>
</table>

### 看板视图与右侧项目概览

<table>
  <tr>
    <td width="50%" align="center">
      <img src="./docs/screenshots/board-view.png" alt="按状态分列的 Board 看板视图" width="100%" />
      <br />
      <sub>按工作流状态分列的三栏 Board 看板视图</sub>
    </td>
    <td width="50%" align="center">
      <img src="./docs/screenshots/board-inspector.png" alt="Board 看板搭配右侧 Properties、Milestones 与 Progress 燃尽图" width="100%" />
      <br />
      <sub>搭配右侧项目 Properties、Milestones 与 Progress 进度趋势曲线</sub>
    </td>
  </tr>
</table>

### `430px` 窄栏伴随模式

<p align="center">
  <img src="./docs/screenshots/compact-mode.png" alt="430px 窄栏置顶伴随模式" width="360" />
  <br />
  <sub><code>430px</code> 窄栏置顶（Always-on-Top）伴随窗口，专为紧贴 Coding Agent 或终端侧边协作打造</sub>
</p>

---

## 核心特性

- **Local-First 本地 SQLite + 乐观 Outbox 队列**
  - 基于 `sql.js`（WASM SQLite）本地持久化；状态流转、优先级、负责人指派、正文编辑与评论先瞬时生效，再通过 Outbox 队列静默双向同步回 GitHub GraphQL。
- **原生 macOS 指定 App 窗口贴附（伴随模式）**
  - 基于零外部依赖的原生 Swift `AXObserver` + `CGWindowList` 监听守护进程，可将 Rail 一键贴附到任意运行中的应用（如 Amp、终端或 IDE）左侧或右侧；支持自动收缩目标窗口腾出空间防遮挡、随目标 App 自动显隐、兼容台前调度（Stage Manager）与多屏，以及手动拖离自动解除。
- **关联 PR 展示与一键合并**
  - 自动发现引用当前 Issue 的 Pull Request，直接呈现 CI 检查状态、来源/目标分支与代码变更统计；支持直接点击 `Ready for review` 解除 Draft，并通过 `Merge` / `Squash and merge` / `Rebase and merge` 一键合并 PR。
- **多账号零配置发现（`gh` CLI + PAT）**
  - 自动探测本机 `gh auth status` 中的多个 GitHub 账号（个人/工作账号并行展示），也支持手动添加 PAT 令牌。
- **Linear 级 macOS 原生质感**
  - 完整适配浅色与深色模式，内置 `Inter Variable` + `PingFang SC` 字体体系与全局三档字号缩放（`⌘-` / `⌘+` / `⌘0`），支持 `Overview` / `Activity` / `Issues` 视图以及 `List` / `Board` 双布局。
- **键盘优先的高速编排交互**
  - **状态切换（`S`）**：悬停状态图标显示 `Time in status` 停留时长，点击或按 `S` 打开可搜索状态面板（支持 `1`–`9` 快捷键）。
  - **归属切换（`A`）**：点击任意头像或按 `A` 弹出 `Assign to...` 面板（`0` 清除、`1`–`9` 快选或输入 `@username` 实时指派）。
  - **优先级调整**：支持列表行、子任务行及详情页快速切换 `No priority / Urgent / High / Medium / Low`。
  - **子任务鱼骨树 & 进度胶囊导航**：列表内 SVG 鱼骨连线，点击进度胶囊（如 `2/12`）弹出 `Open sub-issue...` 搜索导航窗。
  - **全局命令面板（`⌘K`）**：支持顶部范围胶囊切换（`全部 / Issues / Projects / 指令`，按 `Tab` 轮切）、`#编号` 精确直达 Issue、实体按键徽标指令搜索与完整 `↑ / ↓ / ↵ / Esc` 键盘操作。
- **沉浸式 Issue 二级详情页**
  - 顶部完整父级路径面包屑（`Project › #父级 › #当前编号`）、有子任务时**Sub-issues 置顶并支持行内改状态/优先级/归属**、GitHub 真实 **Activity Timeline** 时间线日志 + 评论卡片、`<details><summary>` 折叠块、防溢出可横向滚动 Markdown 表格，以及多 Agent 会话线程直达胶囊。
- **多 Coding Agent 品牌图标与运行状态感知**
  - 支持隐形 HTML 注释协议 `<!-- rail:agent {...} -->`（及常见 URL 自动兜底）与评论区自动缓存，内置 Amp、Claude Code、Codex、Cursor、Devin、Antigravity、Gemini CLI、GitHub Copilot、OpenCode、Windsurf、Cline、Roo Code、Kiro、Trae、Goose、Manus 等 16 款主流 Agent 品牌图标及实时状态指示点（运行中 / 待验收）。
- **开箱即用通用 Agent Skill 与自动同步 Workflow（`apps/desktop/skills/rail-kanban/`）**
  - 直接把本仓库丢给任意 Agent，即可自动创建并对齐 GitHub Project v2、把需求拆成父子鱼骨树 Issue、绑定多 Agent 实时徽章，并配置 GitHub Actions 自动同步工作流。
- **反向创建 Project 与私有仓库**
  - 支持在客户端内直接新建 GitHub Project v2（可选从模板 Project 克隆字段结构）并自动绑定或创建私有承载仓库。

---

## 丢给任意 Coding Agent 一键玩起来

仓库内置了标准 Agent Skill（[`apps/desktop/skills/rail-kanban/SKILL.md`](./apps/desktop/skills/rail-kanban/SKILL.md)），自带一键初始化 Project v2 的脚本与零依赖 GitHub Actions 同步工作流，通用于 **Claude Code、Codex、Amp、Cursor、Antigravity、OpenCode、Devin、Windsurf、Cline、GitHub Copilot** 等工具。

全局安装该 Skill：

```bash
npx skills add iceginqxf-rgb/rail
```

或者直接把仓库链接 / 目录丢给你的 Agent，并发送：

> 请读取 `https://github.com/iceginqxf-rgb/rail/blob/main/apps/desktop/skills/rail-kanban/SKILL.md`（或本地 `apps/desktop/skills/rail-kanban/SKILL.md`），为当前仓库初始化并配置兼容 Rail 的 GitHub Project v2 与 `.github/workflows/rail-project-sync.yml`，按需求拆解出父子 Issue 鱼骨树，并打上 `<!-- rail:agent ... -->` 会话徽章配合 Rail 使用。

---

## 快速开始

### 下载安装

可直接前往 [GitHub Releases](https://github.com/iceginqxf-rgb/rail/releases/latest) 下载预构建的 macOS（Apple Silicon）`.dmg` 或 `.zip` 安装包。

### 环境要求

- **macOS**（Apple Silicon / Intel）
- **Node.js** 22.12+ 与 **pnpm** 10.26+
- 已登录的 **GitHub CLI（`gh`）**（需包含 `repo` 与 `project` 权限）：
  ```bash
  gh auth login -s project,repo
  ```

### 本地开发

```bash
git clone https://github.com/iceginqxf-rgb/rail.git
cd rail
pnpm install
pnpm dev
```

首次运行 `pnpm dev` 或 `pnpm install:mac` 时会下载 Electron。如果访问 GitHub 较慢，可以把 `ELECTRON_MIRROR` 设为你信任的镜像地址。

### 打包并安装到 `/Applications/Rail.app`

```bash
pnpm install:mac
```

该命令会自动编译原生 Swift 窗口贴附辅助程序、构建 Electron 应用、根据 `apps/desktop/resources/icon.png` 生成多分辨率 `.icns` 图标，自动使用本机可用的 Apple 签名证书签名（以保证重装后 macOS 辅助功能权限持久生效；无本地证书时自动回退 Ad-hoc 签名），并安装至 `/Applications/Rail.app`（仅需打包到 `apps/desktop/dist/Rail.app` 不安装可运行 `pnpm package:mac`）。

---

## 常用快捷键

| 快捷键 | 功能 |
| --- | --- |
| `⌘ K` | 打开全局命令面板 |
| `⌘ \` | 收起 / 展开左侧边栏 |
| `⌘ R` | 立即全量同步 GitHub |
| `C` | 新建 Issue |
| `V` | 切换 List / Board 视图 |
| `S` | 修改状态（列表悬停行或当前选中 Issue） |
| `A` | 切换负责人（列表悬停行或当前选中 Issue） |
| `⌘ +` / `⌘ -` / `⌘ 0` | 放大 / 缩小 / 重置全局字号 |
| `Esc` | 返回列表 / 关闭弹窗 |

---

## 目录结构

```text
├── packages/
│   ├── core/          # @rail/core · MCP 服务端和 Worker 运行时
│   ├── ui/            # @rail/ui · MCP App
│   └── hosts/         # harness-workstream · Antigravity, Claude Code, Codex, Grok Bot
├── apps/desktop/      # @rail/desktop · Electron
│   ├── src/
│   │   ├── main/          # Electron 主进程、SQLite (sql.js)、gh 鉴权、GitHub GraphQL 与 Outbox 同步引擎
│   │   ├── preload/       # 类型安全的 contextBridge IPC 接口 (window.rail)
│   │   ├── renderer/      # React 19 + Tailwind v4 + Zustand 前端工作区
│   │   └── shared/        # 前后端共享类型与纯函数（父子树构建、状态归一化、多 Agent 解析等）
│   ├── skills/
│   │   └── rail-kanban/   # 通用 Agent Skill、Project v2 一键初始化脚本与 GitHub Actions 同步工作流模板
│   ├── native/            # macOS 原生 Swift 窗口贴附监听程序 (mac-window-dock.swift)
│   ├── scripts/           # 原生辅助程序编译与 macOS .app 打包脚本 (package-mac.mjs)
│   ├── resources/         # 应用图标资源 (icon.svg, icon.png)
│   └── tests/             # Vitest 单元测试（SQLite 持久化、Outbox 队列与解析逻辑）
├── docs/screenshots/  # macOS 真实工作区截图
└── AGENTS.md          # 给 Coding Agent 的仓库总入口说明
```

---

## 后续路线图（Roadmap）

围绕「衔接人 + Agent、让长程项目进入开发心流」，后续会继续补齐的实用能力包括：

- [x] **关联 PR 与 CI 状态直出 / 一键合并**：在 Issue 详情页内直接展示关联 PR、CI 检查通过状态、Draft 一键 `Ready for review` 以及 `Merge / Squash / Rebase` 合并。
- [x] **Agent 运行心跳与实时进度**：通过 `<!-- rail:agent ... -->` 隐形协议直接在列表/看板与评论区感知运行中、待验收等实时状态。
- [x] **更多 Agent 会话适配器与品牌图标**：全面覆盖 Amp、Claude Code、Codex、Cursor、Devin、Antigravity 等 16 款主流 Coding Agent，支持专属图标与直达。
- [x] **通用 Agent 拆单 Skill 与 GitHub Actions 自动同步**：提供开箱即用的 [`apps/desktop/skills/rail-kanban/`](./apps/desktop/skills/rail-kanban/SKILL.md) 技能与工作流模板，丢给任意 Agent 即可建板开干。
- [ ] **增量同步与轻量通知**：当后台 Agent 完成关键子任务或进入阻塞待验收时提供克制的桌面提醒。
- [ ] **GitHub Actions 自动构建分发**：提供带签名的 DMG 与跨平台安装包。

---

## 开源协议

[MIT](./LICENSE)
