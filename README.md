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

<p align="center">
  <img src="./docs/screenshots/list-view.png" alt="Rail — List view with sub-issue fishbone tree and Project inspector" width="100%" />
</p>

---

## Why Rail?

Coding agents (Claude Code, Amp, Codex, Cursor, and custom MCP runners) are great at turning well-scoped specs into pull requests and commits — **GitHub Issues & Projects v2** already hold that shared truth.

What's missing for long-running multi-day projects is a **high-speed, distraction-free human–agent control plane** on your desktop:
- Review what agents finished, verify acceptance criteria, triage sub-issues, and reprioritize work at Linear speed.
- Keep your workspace local-first in SQLite so switching views, filtering trees, and opening deep issue hierarchies feels instantaneous.
- Dock a `430px` Always-on-Top companion strip right next to your agent terminal or IDE so orchestration never breaks your development flow.

---

## Screenshots

### Linked Pull Requests & One-Click Merge

<table>
  <tr>
    <td width="50%" align="center">
      <img src="./docs/screenshots/issue-merge-pr.png" alt="Linked PR Merge split button, CI checks & Activity timeline" width="100%" />
      <br />
      <sub>Merge / Squash / Rebase split button, CI checks &amp; Activity timeline</sub>
    </td>
    <td width="50%" align="center">
      <img src="./docs/screenshots/issue-draft-pr.png" alt="Draft PR Ready for review action & rich Markdown comments" width="100%" />
      <br />
      <sub>Draft PR &quot;Ready for review&quot; action &amp; rich Markdown comments</sub>
    </td>
  </tr>
</table>

### Kanban Board & Project Inspector

<table>
  <tr>
    <td width="50%" align="center">
      <img src="./docs/screenshots/board-view.png" alt="3-column Board view grouped by workflow status" width="100%" />
      <br />
      <sub>3-column Board view grouped by workflow status</sub>
    </td>
    <td width="50%" align="center">
      <img src="./docs/screenshots/board-inspector.png" alt="Board view with Properties, Milestones & Progress burn-up chart" width="100%" />
      <br />
      <sub>Board view with Properties, Milestones &amp; Progress burn-up chart</sub>
    </td>
  </tr>
</table>

### 430px Compact Companion Mode

<p align="center">
  <img src="./docs/screenshots/compact-mode.png" alt="430px Always-on-Top compact companion strip" width="360" />
  <br />
  <sub>Narrow <code>430px</code> Always-on-Top strip designed to dock cleanly beside your coding agent or terminal</sub>
</p>

---

## Features

- **Local-First SQLite + Optimistic Outbox Sync**
  - Instant UI updates backed by `sql.js` (WASM SQLite) and an offline-tolerant outbox queue that syncs status, priority, assignees, content, comments, and new issues back to GitHub GraphQL.
- **Native macOS Attach-to-App Companion Docking**
  - Dock Rail flush beside any running macOS app (e.g., Amp, terminal, or IDE) powered by a zero-dependency native Swift `AXObserver` + `CGWindowList` helper. Supports `Left / Right` dock side, automatic target window resizing to prevent overlap, auto-hide/show with the target app, Stage-Manager-safe floating layering, persistent custom width, and drag-to-detach.
- **Linked Pull Requests & One-Click Merge**
  - Automatically discovers pull requests referencing each issue, surfaces CI check status, head/base branches, and diff stats, supports `Merge` / `Squash and merge` / `Rebase and merge` directly from the issue drawer, and promotes Draft PRs via `Ready for review`.
- **Multi-Account GitHub (`gh` CLI + PAT)**
  - Automatically discovers all logged-in accounts from local `gh auth status` (including multiple personal/work accounts side by side) and supports manual Personal Access Tokens.
- **Linear-Crafted macOS Workspace**
  - Native Light & Dark themes, bundled `Inter Variable` + `PingFang SC` typography, scalable font sizes (`⌘-` / `⌘+` / `⌘0`), `Overview` / `Activity` / `Issues` views, and a `430px` compact Always-on-Top companion mode.
- **Keyboard-First Triage & Navigation**
  - **Status Picker (`S`)**: Hover any status icon for `Time in status`, or press `S` / click to search and switch workflow states (`1`–`9`).
  - **Assignee Picker (`A`)**: Click any avatar or press `A` to assign/unassign owners (`0`–`9` or `@username`).
  - **Priority Picker**: Switch `No priority / Urgent / High / Medium / Low` from list rows, sub-issues, or the detail rail.
  - **Sub-issue Tree & Quick Jump**: Fishbone SVG parent–child tree in List view plus `Open sub-issue...` searchable popover on progress pills (`done/total`).
  - **Command Palette (`⌘K`)**: Spotlight-style palette with scope capsule switching (`All / Issues / Projects / Commands`, `Tab` to cycle), `#number` exact issue jumps, searchable commands with macOS keycaps, and full keyboard navigation.
- **Deep Issue Detail View**
  - Full ancestor breadcrumb trail (`Project › #Parent › #Child`), top-mounted interactive **Sub-issues** section, real GitHub **Activity Timeline** events interleaved with comment cards, collapsible `<details><summary>` accordions, horizontally scrollable Markdown tables, and one-click links to referenced Amp threads.
- **Reverse Project & Repo Bootstrapping**
  - Create new GitHub Projects v2 (optionally cloned from a template project) and bind or create private backing repositories directly from Rail.

---

## Quick Start

### Download

Prebuilt macOS (Apple Silicon) `.dmg` and `.zip` packages are available on [GitHub Releases](https://github.com/iceginqxf-rgb/rail/releases/latest).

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

This compiles the native Swift window-dock helper, builds the Electron bundle, generates the multi-resolution `.icns` icon from `resources/icon.png`, signs `dist/Rail.app` using an available local Apple code-signing certificate (preserving macOS Accessibility permissions across rebuilds, falling back to ad-hoc `-` when none exists), and installs `/Applications/Rail.app`. (Use `pnpm package:mac` if you only want `dist/Rail.app` without installing.)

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
├── native/            # Native macOS Swift window-dock helper (mac-window-dock.swift)
├── docs/screenshots/  # Real macOS workspace screenshots
├── scripts/           # Native helper builder & macOS .app packager (package-mac.mjs)
├── resources/         # App icon assets (icon.svg, icon.png)
└── tests/             # Vitest unit tests for SQLite persistence, outbox & helpers
```

---

## Roadmap

Rail is actively evolving around one goal: **keeping long-horizon human + agent projects in flow**. Planned additions include:

- [x] **Linked PR Checks & One-Click Merge** — Inline linked PR cards with CI status, Draft promotion (`Ready for review`), and `Merge / Squash / Rebase` directly in the issue detail drawer.
- [ ] **Live Agent Run Signals** — Surface active agent runs, heartbeats, and execution status inline on issues.
- [ ] **Multi-Agent Thread Adapters** — Detect and deep-link sessions across Claude Code, Codex, Amp, and Cursor beyond thread URLs.
- [ ] **Background Delta Sync & Notifications** — Lightweight webhook/polling delta updates with unobtrusive macOS notifications when an agent finishes or blocks.
- [ ] **Custom Templates & Acceptance Checklists** — One-click sub-issue decomposition templates tailored for agent execution handoffs.
- [ ] **Cross-Platform Packaging & Auto-Updater** — Signed releases and DMG/Linux/Windows packaging via GitHub Actions.

---

## License

[MIT](./LICENSE)
