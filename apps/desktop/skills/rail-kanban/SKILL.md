---
name: rail-kanban
description: "Set up and operate a Rail-ready GitHub Projects v2 kanban workflow for any repository using GitHub CLI (gh). Use when asked to bootstrap a project board for Rail, install the Rail GitHub Actions sync workflow, decompose user requirements into numbered parent and sub-issues (Fishbone Tree), bind live coding-agent session badges, or keep issue statuses, PRs, and verification evidence aligned."
---

# Rail Kanban & Workflow Automation

Keep human–agent collaboration fast and structured by making **GitHub Issues + GitHub Projects v2** the shared source of truth so **Rail** stays automatically synchronized on desktop.

## Prerequisites & Multi-Account Safety

1. **Resolve Target `OWNER` and `REPO`**:
   Infer from `git remote get-url origin` unless the user specifies another owner/repo.
2. **Scope `GH_TOKEN` Per Command (Never Mutate Global `gh auth switch`)**:
   Multiple agents or threads may share the machine across different GitHub accounts. Always resolve and export a scoped token inside the command invocation:
   ```bash
   export GH_TOKEN="$(gh auth token -u "$OWNER" 2>/dev/null || gh auth token)"
   ```
   Verify scopes include both `repo` and `project` (`gh auth status`). If missing, ask the user to run `gh auth refresh -s project,repo`.
3. **Public-Repo Privacy Guardrail**:
   Before creating internal roadmap/kanban issues, inspect repository visibility:
   ```bash
   gh repo view "$OWNER/$REPO" --json isPrivate,hasIssuesEnabled
   ```
   A **private** GitHub Project v2 does **not** hide issues inside a **public** repository. If the code repo is public and the user wants internal planning kept private, ask once before creating a private tracking repo (e.g. `<repo>-board`) or using Rail's built-in reverse project creator.

---

## Step 1 — Bootstrap the GitHub Project v2

Run the bundled script to create or reuse the repository's GitHub Project v2, link it to `$OWNER/$REPO`, ensure canonical Rail `Status` options (`Backlog`, `Todo`, `In Progress`, `In Review`, `Done`, `Canceled`) and `Priority` field (`Urgent`, `High`, `Medium`, `Low`), and print JSON containing every ID you need:

```bash
bash skills/rail-kanban/scripts/bootstrap-project.sh \
  --owner "$OWNER" \
  --repo "$REPO" \
  --title "<Project Name>"
```

- Pass `--project-number <N>` to attach and normalize an existing Project v2 without recreating it.
- Existing `Status` options and items are preserved cleanly; missing canonical columns are added automatically.

---

## Step 2 — Zero-Web GitHub Actions Sync Workflow (Ask Once on Bootstrap)

During project bootstrap, ask the user once if they want server-side GitHub Actions board sync so PR merges, reviews, and web/mobile issue changes keep Project v2 statuses updated automatically even when no agent is active:

- **One-Command Setup (Recommended — Zero Web UI)**:
  Pass `--install-workflow` to `bootstrap-project.sh`:
  ```bash
  bash skills/rail-kanban/scripts/bootstrap-project.sh \
    --owner "$OWNER" \
    --repo "$REPO" \
    --project-number "$PROJECT_NUMBER" \
    --install-workflow
  ```
  This sets `RAIL_PROJECT_NUMBER` and `RAIL_PROJECT_OWNER`, silently pipes your authenticated `gh` token into the repository secret `PROJECT_TOKEN` (zero plaintext output, zero browser clicks), and commits `.github/workflows/rail-project-sync.yml` (copied from `skills/rail-kanban/references/rail-project-sync.yml`).
- **Standalone Secret Pipe (If Workflow File Already Exists)**:
  ```bash
  gh variable set RAIL_PROJECT_NUMBER --repo "$OWNER/$REPO" --body "$PROJECT_NUMBER"
  gh variable set RAIL_PROJECT_OWNER --repo "$OWNER/$REPO" --body "$OWNER"
  gh auth token -u "$OWNER" | gh secret set PROJECT_TOKEN --repo "$OWNER/$REPO"
  ```
- **Rate Limits**: The workflow shares its token owner's GraphQL quota. When that runs out it waits for the reset and retries: up to 65 minutes on public repositories and self-hosted runners, and 15 minutes on GitHub-hosted runners in private repositories, where waiting is billed. Set the repository variable `RAIL_SYNC_MAX_WAIT_MINUTES` to change this (`0` never waits). If the wait would be too long, the run fails and says when to re-run it.
- **Security & Opt-Out**: Never echo or print the token in stdout or logs. If the user prefers to skip server-side sync or already enabled it in Rail Desktop, skip this step cleanly — Rail works 100% without it. *(If `PROJECT_TOKEN` is absent, the workflow exits `0` cleanly and never breaks CI.)*

---

## Step 3 — Decompose Requirements into Fishbone Parent & Sub-Issues

Turn the user's requirements into a concise, verifiable issue tree:

1. **Create Parent Epic + Atomic Sub-Issues**:
   - Each issue needs a crisp title, clear acceptance criteria, and any relevant file/doc pointers.
   - Capture output URLs from `gh issue create`:
     ```bash
     ISSUE_URL=$(gh issue create -R "$OWNER/$REPO" --title "<title>" --body "<body>")
     ```
2. **Link Sub-Issues Natively (Fishbone Tree in Rail)**:
   Fetch each issue's GraphQL `id` via `gh issue view <num> -R "$OWNER/$REPO" --json id --jq '.id'`, then link child → parent:
   ```bash
   gh api graphql -H "GraphQL-Features: sub_issues" -f query='
     mutation($parentId: ID!, $subId: ID!) {
       addSubIssue(input: { issueId: $parentId, subIssueId: $subId }) {
         issue { number }
         subIssue { number }
       }
     }' -f parentId="$PARENT_NODE_ID" -f subId="$SUB_NODE_ID"
   ```
3. **Set `Status` & `Priority`**:
   Use the bundled script for every move, now and later. It adds the issue to the board if needed:
   ```bash
   bash skills/rail-kanban/scripts/set-status.sh --owner "$OWNER" --project-number "$PROJECT_NUMBER" \
     --issue "$ISSUE_URL" --status "In Progress" --priority "High"
   ```
   It costs 2 GraphQL points (3 when it adds the card). The quota is 5,000 points an hour, shared by Rail, every agent and the sync workflow, so **do not** use `gh project field-list`, `item-list`, `view`, or `item-edit` in a loop: they count or list every card and cost about 100 points per call. To read one issue, use `gh api "repos/$OWNER/$REPO/issues/<num>"`, which has its own quota.

---

## Step 4 — Bind Live Multi-Agent Session Badges

Rail renders crisp full-color / adaptive brand badges and live status dots directly inside issue rows, board cards, and the detail drawer by parsing an **invisible HTML comment** in the issue body or latest comments (completely hidden in GitHub's UI):

```html
<!-- rail:agent {"provider":"claude","session":"sess_123","url":"https://claude.ai/code/sess_123","status":"running"} -->
```

- **Supported `provider` IDs** (each gets its dedicated brand icon in Rail):
  `amp`, `claude`, `codex`, `cursor`, `devin`, `copilot`, `antigravity`, `gemini`, `hermes`, `factory`, `opencode`, `windsurf`, `cline`, `roocode`, `kiro`, `trae`, `goose`, `manus` (or any custom `provider` + `label`).
- **Session `status` values**:
  - `"running"` → pulsing green dot
  - `"review"` → amber dot
  - `"idle"` / `"done"` → quiet state
- **Multi-Agent Collaboration (Side-by-Side Badges)**:
  When one agent plans/creates the issue (e.g. `<!-- rail:agent {"provider":"hermes","status":"idle"} -->`) and another develops it in a comment (`<!-- rail:agent {"provider":"factory","status":"running"} -->`), Rail displays both distinct agent badges side-by-side on List rows and Board cards (up to 2 visible pills, with extras folded as `+N`).
- **Updating Status Without Editing Issue Body**:
  Append a new comment containing `<!-- rail:agent ... -->` with the same `url` or `provider` + `session`; Rail lets newer comments supersede older statuses for that session.
- **Zero-Config URL Fallback**:
  Even without the HTML comment, plain URLs matching `ampcode.com/threads/...`, `claude.ai/code/...`, `chatgpt.com/codex/tasks/...`, `cursor.com/agents/...`, `app.devin.ai/sessions/...`, `app.factory.ai/sessions/...`, or GitHub Copilot task URLs are auto-detected.
- **Prefer Local `gh` CLI Over PAT-Based GitHub MCP When Creating/Commenting**:
  When running locally and both `gh` CLI and a PAT-based GitHub MCP server are available, prefer `gh` CLI (`gh issue create/comment/edit/close`, `gh pr create/comment`) over unattributed MCP calls so Rail's local `gh` shim can deterministically preserve your agent attribution badge even across long-session compaction (still include explicit `<!-- rail:agent ... -->` comments whenever you have a session ID or URL).

---

## Step 5 — Linked Pull Requests & Human Acceptance Gate

- **Link PRs for One-Click Merge in Rail**: Include `Closes #<num>` or `Refs #<num>` in every PR body so Rail displays the Linked PR card, CI check badge, `Ready for review`, and `Merge / Squash / Rebase` buttons inside the issue drawer.
- **Never Skip Human Review**:
  - When an agent finishes implementation and local checks pass, set Project v2 `Status` to **`In Review`** with `set-status.sh`, post a verification comment (tests/build run + summary + `<!-- rail:agent {..., "status":"review"} -->`), and wait for the human to inspect or click Merge in Rail.
  - Only move to `Done` and run `gh issue close <num> --reason completed` after human acceptance or PR merge.
