# Agent Guide

- **Using Rail to manage your own project?** If a user pointed you to this repository to set up Rail, decompose tasks, bind live agent badges, and configure the GitHub Project v2 sync workflow for another repo, read and follow [`apps/desktop/skills/rail-kanban/SKILL.md`](./apps/desktop/skills/rail-kanban/SKILL.md).

## Developing Rail Itself

### Architecture

Desktop paths below are relative to `apps/desktop/`. Workstream uses `packages/core/` for the server and watcher, `packages/ui/` for the MCP App and `packages/hosts/` for plugin entry points and tests. Run `pnpm typecheck:all`, `pnpm build:workstream` and `pnpm test:workstream` from the repository root.

- `src/main/`: Electron main process (`index.ts`), `sql.js` SQLite store (`db.ts`), `gh` / PAT auth (`gh-auth.ts`), GitHub GraphQL & outbox sync (`github-graphql.ts`, `sync-engine.ts`), zero-web GitHub Actions workflow setup (`workflow-sync.ts`), transparent local `gh` attribution shim (`gh-shim.ts`), and native macOS window-dock controller (`window-dock.ts`).
- `src/preload/`: Typed `contextBridge` API (`window.rail`).
- `src/renderer/`: React 19 + Tailwind v4 + Zustand UI workspace, bilingual `zh`/`en` i18n (`src/renderer/src/i18n/messages.ts` & `core.ts`), structured filter pills, right-click issue context menu, Settings modal, and native multi-agent brand badges.
- `src/shared/`: Pure shared types (`types.ts`), issue filter/copy helpers (`issue-filters.ts`, `issue-copy.ts`), dock geometry (`dock-geometry.ts`), and multi-agent session attribution (`agent-sessions.ts`: structured `rail:agent` comments, URL matchers, Bot logins, and commit/PR `Co-Authored-By:` trailers).
- `native/`: Zero-dependency Swift macOS window-dock helper (`mac-window-dock.swift`).

### Engineering Invariants & Pitfalls
- **Bilingual i18n (`zh` / `en`)**: All user-facing strings in `src/renderer/src/components/**` must use `useI18n()` (`t(...)`) backed by `src/renderer/src/i18n/messages.ts` with matching `zh` and `en` keys and `{placeholder}` variables (`tests/i18n.test.ts` enforces parity; `useI18n()` exposes `resolvedLanguage`).
- **Node-safe unit tests**: `tsconfig.node.json` includes `tests/**/*`. Unit tests must import only Node-safe modules (`src/shared/*`, `src/main/*`, `src/renderer/src/i18n/core`), never browser/Zustand renderer files.
- **macOS Bash 3.2 compatibility**: Any shell script or generated wrapper (including `src/main/gh-shim.ts`) must avoid Bash 4+ syntax (`${var,,}`, `declare -A`) and avoid false-matching macOS system daemons (walk only the ancestor `ppid` chain). Rail's internal `gh` calls set `RAIL_GH_SHIM_BYPASS=1`.
- **Multi-account `gh` hygiene**: Never mutate global state with `gh auth switch`. Scope every command with `GH_TOKEN="$(gh auth token -u iceginqxf-rgb)"` (or target owner) and wrap `gh` / `git push` calls in a short retry loop to handle transient SSL/EOF errors.
- **GitHub GraphQL budget**: The quota (5,000 points an hour) is shared by Rail, every agent and the sync workflow. A list nested inside a list is billed per parent row, so keep board queries to `fieldValueByName` and few nested connections. Move cards with `apps/desktop/skills/rail-kanban/scripts/set-status.sh`; never use `gh project field-list` / `item-list` / `view` (about 100 points per call). Boards are read as an index first (`board-read.ts`, 1 point per 100 cards), then only changed issues; pass the local revision to every store call so an older read cannot undo an edit. Every automatic refresh goes through `refreshCooldownMs` (budget tiers in `sync-policy.ts`); never call GitHub on a timer or event directly. Lists of boards, PR lists, issue activity and workflow checks go through a `ReadGate` (`read-gate.ts`), keyed by what is read rather than by who asks: one read at a time, a shared age, nothing sent while the account is paused, and the last answer kept when a read fails. After a change, read with `fresh`. Actions that cannot be queued, such as a merge, run through `once` and check `assertNotPaused` first. App queries are named (`query RailBoard`) and metered per trigger in `api_usage`. Edit `rail-project-sync.yml` in all three copies (`.github/workflows/`, `apps/desktop/skills/rail-kanban/references/`, `src/main/workflow-sync.ts`).
- **Saving edits**: Every change goes through the queue (`queueWrite`, then `outbox.ts`), one entry per field of a card; a waiting entry takes the newer value. A board read never overwrites a queued field. Setting a value may be sent again after a lost connection; creating an issue or comment may not, so Rail looks for it on GitHub first. After five rejections the change stays on the card and the person decides (`StuckWritesNotice`).
- **Verification gate before committing**:
  - `pnpm typecheck`
  - `pnpm test`
  - `pnpm build` (and `pnpm install:mac` when updating `/Applications/Rail.app` on macOS)
- **Privacy hygiene**: Keep personal usernames, local `$HOME` / absolute paths, and unrelated private repo names out of tracked source files, tests, skills, commits, issues, PRs, and screenshots.
- **UI Elevation & Theme Discipline**: Never add an outer CSS `border` class to modals, popovers, dropdowns, or floating pills that already use `shadow-[var(--shadow-popover)]` (which provides its own 1px hairline ring; stacking `border` produces a thick gray rim). Use semantic `--btn-primary-bg` / `--btn-primary-hover` / `--btn-primary-text` for primary CTA buttons (Obsidian Monochrome) and `--accent` / `--accent-text` (`#3E63DD` Cobalt) for switches, Done status, progress indicators, and links — never hardcode `#5E6AD2`.

### Dogfooding Workflow & Upcoming Roadmap
- Track work in this repository's GitHub Project **#8** (`PVT_kwHOD_G0l84BusYg`, Status field `PVTSSF_lAHOD_G0l84BusYgzhsvok4`: `Backlog: ce392fbc`, `Todo: 6a26f930`, `In Progress: ef904214`, `In Review: c636b6a6`, `Done: 462439b6`, `Canceled: 94f597ee`; Priority field `PVTSSF_lAHOD_G0l84BusYgzhsvop4`: `High: 60236ca9`).
- Always develop on a feature branch linked to an Issue, open a PR (`Closes #<num>`), move the Issue to `In Review`, rebuild `/Applications/Rail.app` via `pnpm install:mac`, and wait for human acceptance before merging or cutting a release.
- **Next Major Epic (`v0.4.0`)**: Issue `#16` — One-click Dispatch Issue to Coding Agent TUI with isolated `~/.rail/worktrees`.

### macOS Release Flow
1. Bump `version` in `apps/desktop/package.json`, commit on `main`, push `main`, and push git tag `vX.Y.Z`.
2. Run `pnpm install:mac` to build and sign `apps/desktop/dist/Rail.app` + update `/Applications/Rail.app`.
3. Package `apps/desktop/dist/Rail-X.Y.Z-mac-arm64.zip` (`ditto -c -k --sequesterRsrc --keepParent apps/desktop/dist/Rail.app ...`) and `apps/desktop/dist/Rail-X.Y.Z-mac-arm64.dmg` (`hdiutil create ... -format UDZO`).
4. Create a **draft** release (`gh release create vX.Y.Z --draft`), look up its `upload_url` via `gh api repos/iceginqxf-rgb/rail/releases`, upload large assets using bounded `curl --fail --http1.1 --connect-timeout 15 --speed-time 25 --speed-limit 4096`, then publish with `gh release edit vX.Y.Z --draft=false`.
