# Agent Guide

- **Using Rail to manage your own project?** If a user pointed you to this repository to set up Rail, decompose tasks, bind live agent badges, and configure the GitHub Project v2 sync workflow for another repo, read and follow [`skills/rail-kanban/SKILL.md`](./skills/rail-kanban/SKILL.md).

## Developing Rail Itself

### Architecture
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
1. Bump `version` in `package.json`, commit on `main`, push `main`, and push git tag `vX.Y.Z`.
2. Run `pnpm install:mac` to build and sign `dist/Rail.app` + update `/Applications/Rail.app`.
3. Package `dist/Rail-X.Y.Z-mac-arm64.zip` (`ditto -c -k --sequesterRsrc --keepParent dist/Rail.app ...`) and `dist/Rail-X.Y.Z-mac-arm64.dmg` (`hdiutil create ... -format UDZO`).
4. Create a **draft** release (`gh release create vX.Y.Z --draft`), look up its `upload_url` via `gh api repos/iceginqxf-rgb/rail/releases`, upload large assets using bounded `curl --fail --http1.1 --connect-timeout 15 --speed-time 25 --speed-limit 4096`, then publish with `gh release edit vX.Y.Z --draft=false`.
