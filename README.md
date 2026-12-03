<p align="center">
  <img src="./resources/icon.png" width="96" height="96" alt="Rail" />
</p>

<h1 align="center">Rail</h1>

<p align="center">
  <strong>The bridge between humans and AI agents — keeping every long-horizon agentic project in flow.</strong>
</p>

<p align="center">
  <a href="./README.md">English</a> · <a href="./README.zh-CN.md">简体中文</a> · <a href="./LICENSE">MIT License</a>
</p>

---

## Why Rail?

Coding agents (Claude Code, Amp, Codex, Cursor, and custom MCP runners) are great at turning well-scoped specs into pull requests and commits — **GitHub Issues & Projects v2** already hold that shared truth.

What's missing for long-running multi-day projects is a **high-speed, distraction-free human–agent control plane** on your desktop:
- Review what agents finished, verify acceptance criteria, triage sub-issues, and reprioritize work at Linear speed.
- Keep your workspace local-first in SQLite so switching views, filtering trees, and opening deep issue hierarchies feels instantaneous.
- Dock a `430px` Always-on-Top companion strip right next to your agent terminal or IDE so orchestration never breaks your development flow.

---

## Features

- **Local-First SQLite + Optimistic Outbox Sync**
  - Instant UI updates backed by `sql.js` (WASM SQLite) and an offline-tolerant outbox queue that syncs status, priority, assignees, content, comments, and new issues back to GitHub GraphQL.
- **Multi-Account GitHub (`gh` CLI + PAT)**
  - Automatically discovers all logged-in accounts from local `gh auth status` (including multiple personal/work accounts side by side) and supports manual Personal Access Tokens.
- **Linear-Crafted macOS Workspace**
  - Native Light & Dark themes, bundled `Inter Variable` + `PingFang SC` typography, scalable font sizes (`⌘-` / `⌘+` / `⌘0`), `Overview` / `Activity` / `Issues` views, and a `430px` compact Always-on-Top companion mode.
- **Keyboard-First Triage & Navigation**
  - **Status Picker (`S`)**: Hover any status icon for `Time in status`, or press `S` / click to search and switch workflow states (`1`–`9`).
  - **Assignee Picker (`A`)**: Click any avatar or press `A` to assign/unassign owners (`0`–`9` or `@username`).
  - **Priority Picker**: Switch `No priority / Urgent / High / Medium / Low` from list rows, sub-issues, or the detail rail.
  - **Sub-issue Tree & Quick Jump**: Fishbone SVG parent–child tree in List view plus `Open sub-issue...` searchable popover on progress pills (`done/total`).
  - **Command Palette (`⌘K`)**: Jump across projects, issues, themes, and sync actions without leaving the keyboard.
- **Deep Issue Detail View**
  - Full ancestor breadcrumb trail (`Project › #Parent › #Child`), top-mounted interactive **Sub-issues** section, real GitHub **Activity Timeline** events interleaved with comment cards, collapsible `<details><summary>` accordions, horizontally scrollable Markdown tables, and one-click links to referenced Amp threads.
- **Reverse Project & Repo Bootstrapping**
  - Create new GitHub Projects v2 (optionally cloned from a template project) and bind or create private backing repositories directly from Rail.

---

## Quick Start

### Prerequisites

- **macOS** (Apple Silicon / Intel)
- **Node.js** 20+ & **pnpm**
- **GitHub CLI (`gh`)** authenticated with `repo` and `project` scopes:
  ```bash
  gh auth login -s project,repo
  ```

### Development

```bash
git clone https://github.com/iceginqxf-rgb/rail.git
cd rail
pnpm install
pnpm dev
```

### Build & Install to `/Applications/Rail.app`

```bash
pnpm install:mac
```

This builds the Electron bundle, generates the multi-resolution `.icns` icon from `resources/icon.png`, ad-hoc signs `dist/Rail.app`, and installs `/Applications/Rail.app`. (Use `pnpm package:mac` if you only want `dist/Rail.app` without installing.)

---

## Keyboard Shortcuts

| Shortcut | Action |
| --- | --- |
| `⌘ K` | Open Command Palette |
| `⌘ \` | Toggle Left Sidebar |
| `⌘ R` | Sync All GitHub Accounts |
| `C` | Create New Issue |
| `V` | Toggle List / Board View |
| `S` | Change Status (hovered / selected issue) |
| `A` | Assign Owner (hovered / selected issue) |
| `⌘ +` / `⌘ -` / `⌘ 0` | Increase / Decrease / Reset Font Size |
| `Esc` | Close Detail View / Active Popover |

---

## Project Structure

```text
├── src/
│   ├── main/          # Electron main process, SQLite (sql.js), gh auth, GitHub GraphQL & outbox sync
│   ├── preload/       # Typed contextBridge IPC API (window.rail)
│   ├── renderer/      # React 19 + Tailwind v4 + Zustand UI workspace
│   └── shared/        # Shared TypeScript models & pure tree/status helpers
├── scripts/           # macOS .app packager & installer (package-mac.mjs)
├── resources/         # App icon assets (icon.svg, icon.png)
└── tests/             # Vitest unit tests for SQLite persistence, outbox & helpers
```

---

## Roadmap

Rail is actively evolving around one goal: **keeping long-horizon human + agent projects in flow**. Planned additions include:

- [ ] **Agent Activity & PR/CI Signals** — Surface active agent runs, linked PR checks, and review readiness inline on issues.
- [ ] **Multi-Agent Thread Adapters** — Detect and deep-link sessions across Claude Code, Codex, Amp, and Cursor beyond thread URLs.
- [ ] **Background Delta Sync & Notifications** — Lightweight webhook/polling delta updates with unobtrusive macOS notifications when an agent finishes or blocks.
- [ ] **Custom Templates & Acceptance Checklists** — One-click sub-issue decomposition templates tailored for agent execution handoffs.
- [ ] **Cross-Platform Packaging & Auto-Updater** — Signed releases and DMG/Linux/Windows packaging via GitHub Actions.

---

## License

[MIT](./LICENSE)
