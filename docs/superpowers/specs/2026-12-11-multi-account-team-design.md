# Multi-account Team & solo account switching — Design

Date: 2026-12-11
Status: draft, awaiting approval
Builds on: `2026-12-10-portable-ai-launcher-design.md` and the Team v2 changes in the ledger (split → parallel build → lead check/fix/approve → ≤1 fix round, everything auto-approved).

## 1. Intent

Let the user put **several Claude and several Codex logins** to work on one Team task at the same time, for two reasons together:
- **Speed:** more workers means more parts built in parallel.
- **Usage limits:** when one account runs out, another account takes over its unfinished work automatically.

Also let **solo Claude/Codex** move a conversation to another login of the same tool when the current one hits its limit.

## 2. Goals

- Team start: a **checklist of all saved logins** (Claude and Codex). The user ticks the ones that join, and the last selection on this computer is pre-ticked. At least one login is required, plus the in-charge one.
- The user **picks one ticked login as in charge** (default: last choice on this computer). It splits the task, **builds a part itself**, then checks, fixes small problems and approves.
- The split has **up to one part per ticked login**, and the lead decides how many parts make sense. Each part names different files.
- All parts are built **at the same time** in the same folder, each by its assigned login.
- **Limit handover:** if a worker stops because of a usage or rate limit, its part goes to another free login, same tool first, then the other tool. If none is free, it waits for the first worker that finishes. A login that hit its limit isn't used again in that run. The same applies to the lead's review: if the lead is limited, the review goes to another login.
- **Fix round** (≤1, unchanged) goes to the parts' current owners, in parallel.
- **Solo switch:** when the user quits a solo Claude/Codex session and has other logins of the same tool, the launcher offers *"Continue this conversation with another <tool> login?"*. If they say yes, it carries the conversation over and reopens it with the chosen login.
- Live output from many workers stays readable: each line is tagged with the login, e.g. `[Claude·Bags · build]`, in a different colour per worker.

## 3. Non-goals

- No separate copies or merging: everyone works in one folder, with different files.
- No live screen-watching in solo mode (rejected as fragile). Switching happens when the agent closes.
- No sharing of a single login between two workers in the same run.
- No usage or quota dashboards.

## 4. Anti-goals

- Two workers editing the same file at once because the split assigned it twice.
- A limit error being treated as a normal finished part, so the work silently goes missing.
- A conversation copied into another login's history and then mixed into unrelated projects.
- Team or solo switching ever writing to the host's own `~/.claude` / `~/.codex`.

## 5. Approaches

| | Approach | Trade-off |
|---|---|---|
| **Chosen** | Extend the Team v2 engine: workers are **logins**. The lead splits into ≤N parts. A small scheduler runs parts in parallel and requeues limited parts onto free logins. | Builds on tested code. One folder, so it relies on the split giving out different files. |
| Rejected | Each worker in its own git worktree, then merge | User chose separate files. Needs git, and merging is slow. |
| Rejected | A central coordinator handing out micro-tasks one at a time | Slower and much more complex. |

Solo switching: **offer when the agent closes** (chosen) vs. watching the screen live (rejected: fragile, hard on Windows).

## 6. Design

### 6.1 Workers and IDs
- `Worker = { id, tool, profile, session, bin }`. `id` is a short label unique within the run, made from the login name: `claude-bags`, `codex-adams`, `claude-work`. On a collision, append `-2`.
- The split JSON uses worker ids as `owner`. The split prompt lists the available workers, e.g. "claude-bags (Claude), codex-adams (Codex)…". An unknown owner gets reassigned round-robin to workers without a part. Two parts for one owner are merged, as today.
- The lead is a worker and may own a part.

### 6.2 Scheduler (`runTeam`)
- Inputs: `task, workers[], leadId, runAgent(workerId, phase, prompt), ui, workdir, fixRounds=1`.
- **Split:** done by the lead. If the lead is limited, the next free login (same tool first) does the split. If parsing fails, the whole task becomes one part for the lead.
- **Build:** start every part immediately on its owner. When a run ends:
  - **Success:** the part is done and the worker is free.
  - **Limit** (`isLimitError(output, exitCode)` matches): mark the worker *exhausted*, then put the part back in the queue with a note: "another agent started this; continue from the current files".
  - **Other error:** the part is recorded as failed (as today) and the worker is free.
- Queued parts go to free, non-exhausted workers, same tool as the original owner first. The run ends when every part is done or failed, or when no usable worker is left. Leftover parts are reported as "not done: all accounts hit their limits".
- **Review:** done by the lead. If the lead is exhausted or limited, the first free non-exhausted worker does it, same tool first.
- **Fix round:** fix lines in the review are addressed by worker id (`claude-bags: …`). Unassigned lines go to the lead or its replacement. Fixes run in parallel and use the same handover rule.
- Summary: who built what, handovers, exhausted accounts, time.

### 6.3 Limit detection
- `isLimitError(text, code)` returns true when the exit code isn't 0 and the output (stdout and stderr) matches, case-insensitively: `usage limit|rate limit|rate_limit|429|quota|too many requests|limit reached|hit your limit|out of credits|insufficient_quota|overloaded`.
- The list lives in one exported constant, so it's easy to extend later.

### 6.4 Team start UI
1. A checklist (new `ui.chooseMany`) of all logins: `[x] Claude · Bags (subscription)`. The user types numbers to toggle, `a` for all, `n` for none, and Enter to accept.
   - At least one login must be ticked.
   - Claude logins with no token aren't listed.
   - With nothing saved yet, it offers to add logins.
2. The user chooses which ticked login is in charge.
3. The user types the task.
4. Binaries and sessions are prepared in parallel.
5. The run starts.

The selection is saved per device: `lastProfile.team = { members:[ids], lead:id }`.

### 6.5 Solo switching
- After a solo session closes, if the tool has ≥1 other login, ask once: `Continue this conversation with another Claude login? [y/N]`. The default is No, so normal quits aren't slowed down. Then:
  - Pick the login.
  - Copy the conversation:
    - **Claude:** the project folder `<home>/projects/<escaped cwd>/` from the old session home to the new one.
    - **Codex:** the newest `sessions/**/rollout-*.jsonl` whose cwd matches the work folder.
  - Relaunch with `claude --continue` / `codex resume --last` (Codex also with `--no-daemon`).
- If the copy can't be found, start a fresh session and say so.
- The copied history then belongs to the new login's history, which is acceptable because it's the same user and the same project.

### 6.6 Output
- Each worker gets a distinct colour from a small palette. Tags are `[<Tool>·<login name> · <phase>]`.

## 7. Decided by the user
Both speed and limits; pick the logins each time; separate files in one folder; automatic handover; user picks the in-charge login; the lead builds too; the lead decides the number of parts, max 1 per login; solo switching is offered when the agent closes.

## 8. Builder's calls (marked)
- Worker id format, colour palette, limit regex list, checklist keys.
- The handover tries the same tool first.
- A worker that hit its limit isn't retried in the same run.
- The solo-switch question defaults to No.

## 9. Left to the builder / verify
- The exact Codex session layout for `resume --last` after copying a rollout file. If `resume --last` doesn't find a copied rollout (e.g. it needs a state DB entry), fall back to a fresh session with a notice.
- Claude's escaped-cwd folder naming on Windows. Find it by matching rather than computing it: copy the folder whose `.jsonl` files mention the cwd.
- Tests: a scheduler test with fake runAgent (parallel start, limit handover, all-exhausted, lead-limited review), split normalisation with worker ids, chooseMany, isLimitError, and the solo copy helpers using fixture homes.
