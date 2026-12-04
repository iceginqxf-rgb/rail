# Agent Guide

- **Using Rail to manage your own project?** If a user dropped this repository to you to set up Rail, decompose tasks, bind live agent badges, and configure the GitHub Project v2 sync workflow for their repo, read and follow [`skills/rail-kanban/SKILL.md`](./skills/rail-kanban/SKILL.md).
- **Developing Rail itself?**
  - Architecture:
    - `src/main/`: Electron main process, `sql.js` SQLite store (`db.ts`), `gh` / PAT auth (`gh-auth.ts`), GitHub GraphQL & outbox sync (`github-graphql.ts`, `sync-engine.ts`), and native macOS docking controller (`window-dock.ts`).
    - `src/preload/`: Typed `contextBridge` API (`window.rail`).
    - `src/renderer/`: React 19 + Tailwind v4 + Zustand UI workspace.
    - `src/shared/`: Pure shared types, issue tree/status helpers, dock geometry, and multi-agent session parser (`agent-sessions.ts`).
    - `native/`: Zero-dependency Swift macOS window-dock helper (`mac-window-dock.swift`).
  - Verification before committing changes to Rail:
    - `pnpm typecheck`
    - `pnpm test`
    - `pnpm build` (and `pnpm install:mac` when packaging `/Applications/Rail.app` on macOS)
  - Privacy hygiene: keep personal usernames, local absolute paths, and private repo names out of tracked source files, tests, skills, and screenshots.
