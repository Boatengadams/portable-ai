# Team Split Screen Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans. Checkbox steps.

**Goal:** a live pane per Team login, with zoom, notes, and a hold-on-finish screen.
**Architecture:** a pure renderer plus a small Dashboard controller (ANSI, raw keys). `runTeam` gains `onStatus` and `takeNote` hooks, and `headlessRunner` writes into panes.
**Spec:** `docs/superpowers/specs/2026-12-11-team-split-screen-design.md`

## Global Constraints
- Node built-ins only. It must render with plain ANSI (works in Windows Terminal, conhost on Win10+, xterm, macOS Terminal).
- Never leave the terminal in the alternate screen or raw mode: restore on stop, error, exit and signals.
- Non-TTY keeps today's tagged-line output.

## Review Focus
1. **A tiny window (80×24) with 7 panes** → the compact list is used, with no garbled boxes. Tested in Task 1.
2. **Agent output full of ANSI codes, carriage returns or very long lines** → it's stripped and wrapped, and the box borders stay intact. Tested in Task 1.
3. **The launcher crashes mid-run** → the terminal is restored. Tested in Task 2 (`stop()` is idempotent and is called from `finally`, the exit hook and signal paths).
4. **A note sent to a finished agent, or to an agent that then hits its limit** → it's still delivered before the review, to the part's new owner. Tested in Task 3.

### Task 1: Renderer
**Files:** `app/lib/dashboard.mjs` (`renderScreen`, `stripAnsi`, `wrap`), `app/test/dashboard.test.mjs`
- [ ] Tests:
  - 2 panes at 100×30 → 2 boxes side by side, each line exactly 100 visible chars, headers contain the label and status, and ★ marks the lead.
  - 7 panes at 80×24 → compact list (7 status lines + footer, no box chars).
  - 7 panes at 200×60 → a grid with every pane present.
  - Zoom pane 3 → one box with 3's last lines; `scroll` shows earlier lines.
  - Input `"\x1b[31mred\x1b[0m\rprogress 50%\rprogress 100%\n"` + a 500-char line → no `\x1b` inside the body, the `\r` overwrite is kept (shows `progress 100%`), and the long line is wrapped.
  - The footer has the key help, the last event and the time.
- [ ] RED → implement → GREEN.

### Task 2: Dashboard controller
**Files:** `app/lib/dashboard.mjs` (`Dashboard`), tests in the same file
- [ ] Tests with a fake TTY output and input:
  - `start()` writes the alt-screen and hide-cursor codes; `stop()` writes the restore codes once (calling it twice writes them once).
  - Key `2` → zoom 2; `2` again → grid.
  - `n`, `1`, "use tailwind", Enter → `takeNote("1-id")` returns "use tailwind" once, then null.
  - `q`, `y` → the `onQuit` callback fires.
  - `waitForEnter()` resolves on `\r`.
  - Redraws are throttled: 100 writes cause ≤ 3 renders within 50 ms.
- [ ] RED → implement → GREEN.

### Task 3: `runTeam` hooks and wiring
**Files:** `app/lib/team.mjs`, `app/test/team.test.mjs`
- [ ] Tests:
  - `onStatus` receives working → done for each build, and limit → handover → working for a handed-over part.
  - A note taken after a build adds a `note` phase run for that worker before the review.
  - A note for an idle worker runs before the review.
  - A note for an exhausted worker goes to the part's current owner.
- [ ] Wiring in `runTeamMenu`:
  - If stdout is a TTY, create the Dashboard, route the runner output and `ui.print` into it, and start it.
  - In `finally`, wait for Enter, then `stop()`, then print the summary.
  - `q` stops the team via `stopTrackedChildren`.
- [ ] Smoke test: drive a pty run with fake agent bins (2 logins) and check the box borders and statuses appear, Enter returns to the menu, and the terminal is restored.
- [ ] Full suite → PASS. Then a fresh reviewer and one fix pass.
