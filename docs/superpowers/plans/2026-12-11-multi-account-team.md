# Multi-account Team & Solo Switch Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Team mode runs any number of ticked Claude/Codex logins in parallel with automatic limit handover, and solo mode can carry a conversation over to another login of the same tool.

**Architecture:** Team workers become *logins* identified by short worker ids. `runTeam` turns into a small scheduler: lead splits → every part starts at once → limited parts are requeued onto free logins → lead (or a stand-in) reviews → ≤1 parallel fix round. Solo switching copies the conversation files between two session homes and relaunches with `--continue` / `resume --last`.

**Tech Stack:** Node 24 built-ins only, `node:test`.

**Spec:** `docs/superpowers/specs/2026-12-11-multi-account-team-design.md` (builds on `2026-12-10-portable-ai-launcher-design.md` and the Team v2 ledger entries).

## Global Constraints

- No npm deps. Tests: `node --test "app/test/**/*.test.mjs"` from `BAGS/`.
- Team stays auto-approve-everything (`headlessCommand` unchanged). Solo stays as is apart from the switch offer.
- Never touch host `~/.claude` / `~/.codex`. All copying is between session homes under `<cache>/sessions/`.
- Max 1 fix round. One login = at most one worker per run. A limited login is not reused in the same run.
- Limit regex (case-insensitive, non-zero exit only): `usage limit|rate limit|rate_limit|\b429\b|quota|too many requests|limit reached|hit your limit|out of credits|insufficient_quota|overloaded`.
- Not a git repo: no commits. The ledger is `.superpowers/sdd/portable-ai-launcher/progress.md`.

## Review Focus

1. **Every account hits its limit** → the run ends cleanly, and the summary lists the unfinished parts and the exhausted logins. Test in Task 3.
2. **The lead itself is limited during the split or review** → another login does it. Test in Task 3.
3. **The split names an unknown or duplicate owner, or more parts than workers** → normalised: merged, or reassigned round-robin. Test in Task 3.
4. **Solo switch with no conversation found** (fresh folder, or Codex layout differs) → a fresh session plus a notice, with no crash. Test in Task 5.
5. **Only one login ticked** → it works like solo-in-Team: the lead does everything. Test in Task 3.

---

### Task 1: Limit detection and worker ids

**Files:** Create `app/lib/workers.mjs`, `app/test/workers.test.mjs`

**Interfaces — Produces:**
- `LIMIT_PATTERNS: RegExp`; `isLimitError(text: string, code: number): boolean`. Returns false when `code === 0`.
- `makeWorkers(profiles: Profile[]): {id, tool, profile}[]`. `id` = `${tool}-${slug(name)}`, where slug is lowercase, non-alphanumerics become `-`, trimmed, and empty becomes `login`. Collisions get `-2`, `-3`.
- `tagFor(worker, phase, tty: boolean): string` → `[Claude·Bags · build] `, coloured from the palette `[209, 75, 114, 177, 221, 45, 203, 150]` by worker index when tty.

- [ ] Write tests:
  - `isLimitError("Error: You've hit your usage limit", 1) === true`
  - `isLimitError("HTTP 429 Too Many Requests", 1) === true`
  - `isLimitError("rate limit", 0) === false`
  - `isLimitError("syntax error", 1) === false`
  - `makeWorkers` for profiles named "Bags", "Work", "bags" (claude) and "Adams" (codex) gives ids `claude-bags`, `claude-work`, `claude-bags-2`, `codex-adams`
  - `tagFor(..., false) === "[Claude·Bags · build] "`
- [ ] Run → FAIL. Implement. Run → PASS.

### Task 2: Checklist prompt

**Files:** Modify `app/lib/ui.mjs`, `app/test/ui.test.mjs`

**Interfaces — Produces:** `ui.chooseMany(title, items: {label, value, checked?}[], {min = 1}) : Promise<value[] | null>`.
- It prints `[x]`/`[ ]` lines.
- Input: numbers (space or comma separated) toggle those items; `a` ticks all; `n` clears all; Enter accepts; `q` returns null.
- Accepting with fewer than `min` ticked prints "Tick at least N" and re-asks.

- [ ] Write tests:
  - Input `"\n"` with items 1 and 3 pre-checked returns `[v1, v3]`
  - `"2\n\n"` toggles item 2 on
  - `"n\n1\n\n"` returns `[v1]`
  - `"n\n\n1\n\n"` prints "at least" and then returns `[v1]`
  - `"q\n"` returns null
- [ ] Run → FAIL. Implement. Run → PASS.

### Task 3: Multi-worker scheduler

**Files:** Modify `app/lib/team.mjs`, rewrite `app/test/team.test.mjs`

**Interfaces:**
- Consumes: Task 1 `isLimitError`.
- Produces:
  - `parseSplit(text, workerIds: string[], leadId)` → `{summary, parts:[{owner, task, files}]}` or null.
    - Owners must be worker ids (case-insensitive). Unknown owners are reassigned round-robin to workers without a part, then merged into the lead's part.
    - Duplicate owners are merged. Never more parts than workers.
  - `parseAssignments(text, workerIds, leadId) → {[id]: notes}`. Matches lines like `<id>: …`; unassigned lines go to the lead.
  - `runTeam({task, workers: {id, tool, label}[], leadId, runAgent(id, phase, prompt) → Promise<{text, code}>, ui, workdir, fixRounds = 1, now})` → `{verdict, transcriptDir, verdictClear, seconds, parts:[{task, owner, status: "done"|"failed"|"unfinished", history:[ids]}], exhausted: string[]}`.
    - `runAgent` **resolves** `{text, code}` and does not throw on non-zero. A thrown error counts as `{text: e.message, code: 1}`.
  - Prompts take a `workersList` line, e.g. `"claude-bags (Claude), codex-adams (Codex)"`, so the lead knows the owner ids.
  - Handover prompt suffix: "Another agent started this part and stopped early; continue from the current state of the files."
  - Transcript files: `split.json`, `build-<id>.log` (appended per attempt), `review.md`, `fix-<id>.log`, `summary.md`.
  - Verdicts: `APPROVED`, `FIXED`, `CHANGES_REQUESTED` (when fixRounds is 0), and `INCOMPLETE` (any part unfinished because every worker hit its limit).
- Scheduler algorithm (not determined by the signatures):
  ```text
  queue = parts; free = all workers; running = {}
  loop: for each queued part, pick a free non-exhausted worker:
          its original owner if free, else the same tool as the owner, else any; start it
        await the first running job to settle
        limit  → exhausted += worker; requeue part (history += worker)
        ok     → part done; worker free
        error  → part failed; worker free
        stop when queue and running are both empty, or when the queue is non-empty and no
        usable worker is free or running (those parts become unfinished)
  ```
  The same `runOn(preferredId, tool, phase, prompt)` helper is used for split and review: try the preferred worker, and if limited, try the next usable worker of the same tool, then any.

- [ ] Write tests with a fake `runAgent`, keyed by worker id:
  - **Parallel:** 3 workers and 3 parts must all be started before any settles (a barrier of 3).
  - **Limit handover:** `codex-adams` returns `{code: 1, text: "usage limit"}`. Its part is redone by `codex-b`, which is free once its own part finishes. The part's `history` is `["codex-adams", "codex-b"]` and `exhausted` is `["codex-adams"]`.
  - **Same-tool preference:** when both a free claude and a free codex worker exist, a limited codex part goes to codex.
  - **All exhausted:** every build hits its limit, so verdict is `INCOMPLETE`, the summary lists the unfinished parts, and no review runs.
  - **Lead limited at split:** the next worker does the split, and the review is also not run by the exhausted lead.
  - **Split normalisation:** unknown owner `gemini`, duplicate owners, and 5 parts for 2 workers.
  - **One worker:** the lead does split, build and review.
  - **Fix round** is routed by worker id, runs in parallel, and gives verdict `FIXED`.
  - **Unclear review** leads to a fix by the lead and a summary that says "unclear".
  - Keep `parseVerdict` and `describeChanges` tests.
- [ ] Run → FAIL. Implement. Run → PASS.

### Task 4: Team menu wiring

**Files:** Modify `app/lib/team.mjs` (`runTeamMenu`, `headlessRunner`), `app/main.mjs` if needed

**Interfaces — Consumes:** Tasks 1–3, `deps.ensureBinary`, `deps.openSession`, `vault.setLastProfile`.
- **`runTeamMenu`:**
  - Show a `chooseMany` of all usable logins (skip Claude logins with no `secret`). Pre-ticked: `device.lastProfile.team.members`, or on first use one per tool (the last used).
  - If there are no logins, print "Add logins first (Manage logins)".
  - Choose the lead among the ticked logins (default `device.lastProfile.team.lead`).
  - Read the task, then `makeWorkers`.
  - Call `ensureBinary` for each needed tool and `openSession` for each worker, in parallel.
  - `runTeam`, then close every session in `finally` and save `lastProfile.team = {members, lead}` and per-tool last profiles.
- **`headlessRunner(workers, workdir)`:** keyed by worker id. Uses `tagFor`, collects stdout and stderr (stderr included in `text` for limit detection), and resolves `{text, code}`. For Codex, `text` comes from `-o` when the exit code is 0.

- [ ] Smoke test: a scripted pty run with two fake API-key logins per tool shows the checklist and the lead prompt, and quitting at the task prompt leaves no session dirs.
- [ ] Full suite → PASS.

### Task 5: Solo switch with conversation carry-over

**Files:** Create `app/lib/carry.mjs`, `app/test/carry.test.mjs`. Modify `app/main.mjs` (`launchTool`).

**Interfaces — Produces:**
- `exportConversation(tool, fromHome, cwd) → Promise<{files:[{rel, data}]} | null>`
  - **Claude:** find the folder in `fromHome/projects/` whose name equals `cwd` with every non-alphanumeric char replaced by `-`. If there's no exact match, use the folder containing a `.jsonl` file whose text includes `"cwd":"<cwd JSON-escaped>"`. Take the whole folder.
  - **Codex:** take the newest `sessions/**/rollout-*.jsonl` (by mtime) whose first 4 KB contain `"cwd":"<cwd JSON-escaped>"`.
- `importConversation(toHome, bundle) → Promise<void>` writes the files under the same relative paths.
- `resumeArgs(tool) → string[]`: claude `["--continue"]`, codex `["resume", "--last"]`. `interactiveCommand` still adds `--no-daemon` for Codex.
- In `launchTool`:
  - After the solo session closes, if the tool has ≥1 other usable login, ask `Continue this conversation with another <Tool> login?` with default No.
  - If yes: pick a login, re-open the old profile's home (to read the latest saved conversation), `exportConversation`, close the old one without saving, open the new session, `importConversation`, and launch with `resumeArgs`.
  - If the bundle is null, print "Couldn't find the conversation — starting a fresh session" and launch normally.
  - Loop, so the user can switch again.

- [ ] Write tests with fixture homes:
  - **Claude:** cwd `/home/u/my proj` maps to `projects/-home-u-my-proj/a.jsonl`, and is imported into a new home at the same path.
  - **Claude fallback** finds the folder by its jsonl cwd text.
  - **Codex:** picks the newest rollout with a matching cwd and ignores one with another cwd.
  - **No match** → null.
  - `resumeArgs` values.
- [ ] Run → FAIL. Implement. Run → PASS.
- [ ] Real check on Linux: does `codex resume --last` (with `--no-daemon`) find a copied rollout? Use the real binary in a temp CODEX_HOME with a copied rollout and no auth, and see if it lists or attempts that session. Record the result in the ledger. If it doesn't work, keep the fallback notice and document the limitation in the README.

### Task 6: Docs and final review

- [ ] README: a Team section for many logins (checklist, in-charge login, handover, `INCOMPLETE`) and a solo-switch note.
- [ ] Full suite PASS. Fresh reviewer on the changed files (`team.mjs`, `workers.mjs`, `carry.mjs`, `ui.mjs`, `main.mjs`), with this plan's Review Focus. One fix pass for Critical/Important items, then a ledger entry.
