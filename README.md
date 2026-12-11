# BAGS Portable AI

**Claude Code + Codex on a USB stick — for any Linux, Windows or Mac.**

[![Watch the demo: 6 AI agents built an app in 106 seconds, from one USB stick](https://img.youtube.com/vi/kbXb7JA9kV8/hqdefault.jpg)](https://youtu.be/kbXb7JA9kV8)

▶ **[Watch the demo on YouTube](https://youtu.be/kbXb7JA9kV8)** (2 min) · **[Vertical cut (YouTube Short)](https://youtube.com/shorts/GmcMDLNJ5Uw)**

Plug in, run one command, pick **Claude**, **Codex**, or **Team** (both working together), pick a saved login, and work in the folder you're in.

> Project by BAGSGRAPHICS — 2026

---

## 1. One-time setup (needs internet)

Run this once on any computer with internet. It downloads Node.js, Claude Code and Codex for **all** supported computers onto the stick (about **3 GB**), checking every file's checksum.

| Computer | Command (from the stick's `BAGS` folder) |
|---|---|
| Linux / macOS | `sh setup.sh` |
| Windows 10/11 | `setup.bat` |

Re-running is quick: files that are already there are skipped. To move to the newest Claude Code / Codex versions: `sh setup.sh --update`.
To pack only some computers: `sh setup.sh --targets linux-x64,win32-x64`.

Supported: `linux-x64`, `linux-arm64`, `darwin-x64` (Intel Mac), `darwin-arm64` (Apple Silicon), `win32-x64`.

## 2. Daily use: one command

**The first time** on a computer, start it from the stick:

| Computer | First time |
|---|---|
| Linux | `sh /run/media/$USER/BAGSGRAPHIC/BAGS/start.sh` |
| macOS | `sh /Volumes/BAGSGRAPHIC/BAGS/start.sh` |
| Windows | `E:\BAGS\start.bat` (your stick's drive letter) |

It offers to **add the `bags` command** to that computer. Say yes. **From then on**, open a terminal in any project folder and type:

```
bags
```

`bags` finds the stick by itself, whatever drive letter or mount point it gets. If the stick isn't plugged in, it says so. You can add or remove the command any time in **Manage devices → this computer**.

On Linux and macOS, open a new terminal window once after adding it. On Windows it works straight away in a new Command Prompt or PowerShell window.

What happens:

```text
BAGS Portable AI · Linux x64 · kali
Working folder: /home/kali/projects/site
Master password: ********
Device: "Kali-Laptop" (linux-x64)

What do you want to run?
   1) Claude   (last used here: "adams-pro")
   2) Codex    (last used here: "work-api")
   3) Team (Claude + Codex)
   4) Manage logins
   5) Manage devices
   6) Change master password
   q) Back / Quit
```

- **New computer?** It asks you to name it. Next time it recognises the computer and puts the login you last used there at the top.
- **Extra arguments** go straight to Claude/Codex, e.g. `sh start.sh --resume`.
- The first launch on a computer unpacks the programs into that computer's cache (`~/.cache/bags-portable`, `~/Library/Caches/bags-portable`, or `%LOCALAPPDATA%\bags-portable`). Later launches are instant.

## 3. Logins

Each tool can have as many saved logins as you like. Add them from the login list (`+ Add new … login`) or **Manage logins**.

| Login kind | How it's added |
|---|---|
| Claude subscription (Pro/Max) | Launcher runs `claude setup-token`; sign in in the browser, then paste the `sk-ant-…` token it shows |
| Claude API key | Paste your `sk-ant-…` key |
| Codex subscription (ChatGPT) | Launcher runs `codex login`; sign in in the browser |
| Codex API key | Paste your OpenAI `sk-…` key |

Each login keeps its **own history and settings**, which travel with the stick.

In **Manage logins**, choose a login, then **Check login status** to see whether it's set up. This check runs offline and doesn't use any tokens.

## 4. Team mode (many logins at the same time)

1. **Tick the logins that join** from a checklist of all your Claude and Codex logins. Type numbers to tick or untick, `a` for all, and Enter when done. Last time's choice is pre-ticked.
2. **Pick which login is in charge.**
3. **Type the task**, ending with a line containing only `.`. Or type `@task.md` to load it from a file.
4. From here it runs by itself:
   - **Split:** the login in charge splits the task into up to one part per ticked login, each with different files.
   - **Build together:** every part is built **at the same time**. Live output is tagged per login, e.g. `[Claude·Bags · build]`, `[Codex·Adams · build]`.
   - **Usage limits:** if a login hits its usage limit, its part goes to another free login (the same tool first) and continues from the current files. If the login in charge runs out, another login does the check.
   - **Check:** the login in charge checks the result, fixes small things and approves. If there's a bigger problem, it sends one fix round, in parallel.
5. You get a summary: who built what, any hand-overs, which logins hit their limit, and the total time. Results:
   - `APPROVED`
   - `FIXED`: fixes were applied but not checked again.
   - `INCOMPLETE`: every account hit its limit; the summary lists what wasn't done.

### The split screen

While the team works, every login gets its **own live pane** in the same terminal window:

```text
┌ 1 Claude·Bags ★ · build · working 0:42 ─┐┌ 2 Codex·Adams · build · done ✔ ─────────┐
│ Reading Lab/quiz-app/package.json       ││ …                                        │
└─────────────────────────────────────────┘└──────────────────────────────────────────┘
 1-7 zoom · n note · q stop team                                              time 1:12
```

| Key | What it does |
|---|---|
| `1`–`9` | Zoom that pane to full screen. Press the same number (or Esc) to go back to the grid. |
| PgUp / PgDn / ↑ / ↓ | Scroll the zoomed pane. |
| `n` then a number | Send that agent a note, e.g. "use Tailwind". It's applied right after its current step, or before the final check if it has already finished. |
| `q` then `y` | Stop the whole team. |
| Enter (at the end) | Close the panes and show the summary. |

If the window is too small for boxes, you get one status line per agent instead, and zoom still works. Make the window bigger to see the grid.

Everything is saved in `.bags-team/<date-time>/` inside your project.

> ⚠️ **Team mode approves everything automatically.** Agents can run any command and edit any file your user account can, with no sandbox and no prompts. Use it in a project folder, ideally under git. Single Claude / Codex still ask before risky actions.

**Solo account switching:** when you quit Claude or Codex and you have another login of the same tool, you're asked *"Continue this conversation with another login?"*. The answer defaults to No.
- If you say yes, the same conversation reopens on the other account.
- This works best for Claude. Codex may tie a conversation to the account that started it; in that case a fresh session opens and the launcher tells you.

## 5. Security — read this

- All logins and the list of computers are stored **encrypted** (scrypt + AES-256-GCM) in `vault/` on the stick, behind your **master password**.
- **There is no password recovery.** If you forget it, delete the `vault` folder and add your logins again. Your real accounts aren't affected.
- While Claude/Codex runs, the chosen login is unlocked into a private temp folder on that computer (`…/bags-portable/sessions/`). When you exit, it's re-locked onto the stick and the temp folder is deleted. If the computer crashes, the next launch cleans it up.
- The launcher never touches the computer's own `~/.claude`, `~/.codex` or keychain.
- On a computer you don't trust, remember that whoever controls it can see what runs on it.

## 6. Troubleshooting

| Message | Fix |
|---|---|
| `Runtime for … on … is missing. Run "sh setup.sh"…` | Run setup (on a computer with internet), at least for that computer type. |
| `Wrong password` | 3 tries per launch. Caps Lock? |
| `The vault file is damaged. Restore the last backup?` | Say **y**. The stick was probably pulled out while saving. Always eject safely. |
| `Unsupported computer` | Only the 5 targets above are supported (no Windows on ARM, no 32-bit). |
| Windows: double-click opens in the wrong folder | Double-clicking works, but the agents then work in the `BAGS` folder. To work on a project, open `cmd`, `cd` into it, then run `E:\BAGS\start.bat`. |
| `Recovered 1 login session(s) left open by a crash` | Nothing to do. Your refreshed sign-in was saved back to the stick. |

## Folder layout

```text
BAGS/
├── start.sh / start.bat     launcher
├── setup.sh / setup.bat     one-time download
├── app/                     launcher source (Node.js, no dependencies) + tests
├── runtime/                 packed Node / Claude Code / Codex for each computer (from setup)
├── vault/                   your encrypted logins (created on first run)
└── docs/                    design and build plan
```

Run the tests: `node --test "app/test/**/*.test.mjs"` (needs Node 22+).
