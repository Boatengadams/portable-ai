# Team split screen — Design (approved 2026-12-11)

## Intent
While a Team task runs, every login gets its own live pane in the same terminal window. The user can watch each agent work, zoom into one, and send it an extra note.

## Decided by the user
- **Built-in split screen** drawn by the launcher, with no tmux or other install. It must work on Windows, Linux and macOS from the USB.
- **Watch + send a note:** the note reaches that agent after its current step, or right away (before the final check) if it's idle.
- **Grid of all panes + zoom:** press a number to zoom a pane, the same number to return, and PgUp/PgDn to scroll while zoomed.
- **On finish, the panes stay** until the user presses Enter, then the summary is shown and the user returns to the menu.

## Design
- `app/lib/dashboard.mjs`:
  - `renderScreen(state, cols, rows) → string[]` is pure and tested. Each pane has a box with the header `N Label [★] · phase · status time`. The body shows the last lines, with ANSI stripped from agent output and wrapped to the pane width.
  - Below the grid there's a footer with the keys, the latest team event and the total time.
  - Grid size: `cols = ceil(sqrt(n·cols/rows/3))`, capped so a pane is at least 30 columns wide. If a pane would be shorter than 4 rows, the grid becomes a compact list of one status line per agent.
  - `Dashboard` class: `addPane(id, label, color, lead)`, `write(id, text)` (keeps a 2000-line scrollback per pane), `setStatus(id, status, phase)`, `event(text)`, `start()` / `stop()`.
  - It uses the alternate screen, hides the cursor, redraws at most 10×/s and on resize, and puts stdin in raw mode for keys.
  - `waitForEnter()` handles the end of the run.
  - Note entry happens inside the footer: `n` → pane number → type text → Enter.
- `runTeam` gets two optional hooks:
  - `onStatus(id, status, phase)` (statuses: waiting, working, done, limit, failed, handover).
  - `takeNote(id) → string|null`, which is checked after each successful build or fix of that worker and once for every worker before the review. A note causes a `note` phase run on that worker: "The user adds: … Apply it to your part."
- `headlessRunner` writes each agent's output to `dashboard.write(id, …)` when a dashboard is active; otherwise it prints tagged lines as today.
- `ui.print` during the run goes to `dashboard.event`.
- Ctrl+C and `q` (with a y/N confirm) stop the team using the existing child cleanup. The screen is always restored, including on crash.
- Non-TTY (pipes, tests): no dashboard.

## Not in scope
Mouse support, chatting with an agent while it runs, or per-pane interactive TUIs.
