# BAGS Portable AI Launcher — Design

Date: 2026-12-10
Status: draft, awaiting approval

## 1. Intent

One folder on the BAGSGRAPHIC USB stick (exFAT, ~14 GB free) that turns any
Linux, Windows, or macOS computer into a ready AI-coding station. Plug in, run
one command, choose **Codex**, **Claude**, or **Team**, choose a saved login,
and work in the folder you launched from. Logins live on the stick, protected
by a master password, so they can be reused on any computer later.

It merges the ideas of `Boatengadams/codex-portable` (portable Codex, account
profiles, extract-to-temp because USB can't execute) and
`techjarves/ClaudeCode-Portable` (portable official Claude Code), and adds a
Team mode where both agents collaborate on one task.

## 2. Goals

- Single entry point: `sh start.sh` (Linux/macOS), `start.bat` (Windows).
- Automatic host detection: OS + CPU arch → correct binaries.
- Remembers each computer by a stable device ID and friendly name; pre-selects
  the login last used on that computer.
- Main menu: Codex / Claude / Team / Manage logins / Manage devices / Quit.
- Multiple saved logins per tool; each is either a subscription login or an
  API key.
- All logins (and device list) encrypted at rest with one master password.
- Team mode: Plan → Build → Review loop between Claude and Codex, lead chosen
  per task, user approves the plan only.
- Works offline-from-installs: all runtimes for all OSes pre-packed on the
  stick by a one-time setup (internet still needed to talk to the AI).

## 3. Non-goals

- No browser dashboard, no third-party providers (OpenRouter, Gemini, Ollama…)
  — official Claude Code and Codex CLIs only.
- No import of old codex-portable profiles (fresh start).
- No password recovery. Forgotten master password = re-create logins.
- No 32-bit or Windows-on-ARM support (unless trivially available).

## 4. Anti-goals (failure even if it "works")

- Plaintext credentials left on the USB, or left on a host after a normal exit.
- Logins from one profile leaking into another profile's history/config.
- Writing anything into the host user's real `~/.claude`, `~/.codex`,
  keychain, or global npm — the host must stay untouched.
- Team mode silently making large changes the user never approved a plan for.

## 5. Constraints (found during recon)

- **exFAT**: no exec bit, no symlinks, case-insensitive. On Linux/macOS
  nothing can be executed from the stick → every binary is stored as an
  archive and extracted to a per-user host temp/cache dir before running
  (same trick as codex-portable). Launch via `sh start.sh`, never `./start.sh`.
- **Credentials must be files while an agent runs**: Codex reads
  `$CODEX_HOME/auth.json`; Claude reads its config dir (`CLAUDE_CONFIG_DIR`).
  So a profile is decrypted into a private host temp dir (mode 0700) for the
  session, then re-encrypted on exit (captures refreshed tokens / history),
  and the temp dir is wiped.
- **Claude on macOS stores OAuth in the Keychain**, not in files. Therefore
  Claude *subscription* profiles are created via `claude setup-token` and
  stored as a long-lived token, injected as `CLAUDE_CODE_OAUTH_TOKEN`. This
  works identically on all three OSes and never touches the host keychain.
- Codex subscription profiles use the normal ChatGPT login flow inside the
  temporary `CODEX_HOME`, then `auth.json` (+ session files) is captured into
  the vault. Builder must force file-based credential storage for Codex
  (config option `cli_auth_credentials_store = "file"` or equivalent) so it
  never writes the host keychain.

## 6. Approaches considered

| | Approach | Trade-off |
|---|---|---|
| **A (chosen)** | Portable Node.js app + thin `start.sh`/`start.bat` bootstraps | One codebase for menus, crypto (built-in `node:crypto`), device detection, Team orchestration. ~100 MB of Node runtimes on the stick. |
| B | Pure shell (`.sh` + `.bat`) like codex-portable | No runtime, but encryption and Team mode in batch are fragile; two diverging copies of logic. |
| C | Compiled Go binary per OS | Cleanest UX, but needs rebuilds for every change; hard to tweak by hand. |

User picked **A** because all three OSes share one tested codebase, which
matters most for the encrypted login handling.

## 7. Design

### 7.1 Layout on the stick

```text
BAGS/
├── start.sh              # Linux/macOS bootstrap (POSIX sh)
├── start.bat             # Windows bootstrap
├── setup.sh / setup.bat  # one-time: download & pack all runtimes for all OSes
├── app/                  # launcher source (Node ESM, no native deps)
├── runtime/
│   ├── node/<os>-<arch>.tar.gz|.zip
│   ├── claude/<os>-<arch>.(tar.gz|zip)
│   ├── codex/<os>-<arch>.(tar.gz|zip)
│   └── manifest.json     # pinned versions + sha256 per archive
├── vault/
│   ├── vault.enc         # encrypted index: profiles + devices
│   └── profiles/<id>.enc # encrypted per-profile home (tar), see 7.4
└── docs/
```

Targets: `linux-x64`, `linux-arm64`, `darwin-x64`, `darwin-arm64`, `win32-x64`.

### 7.2 Bootstrap (`start.sh` / `start.bat`)

1. Detect OS/arch.
2. Extract `runtime/node/<os>-<arch>` to host cache
   (`$XDG_CACHE_HOME|~/.cache/bags-portable/<version>/`, macOS
   `~/Library/Caches/bags-portable/…`, Windows `%LOCALAPPDATA%\bags-portable\…`)
   only if missing or version/sha mismatch. On Windows, running directly from
   the stick is allowed but extraction is still preferred for speed.
3. Run `node app/main.mjs "$@"` with `BAGS_ROOT` pointing at the stick folder.

The Node app does the same lazy extraction for the Claude and Codex binaries.

### 7.3 Main flow

```text
$ sh start.sh
 BAGS Portable AI  ·  Linux x64  ·  device: "Kali-Laptop" (known, last seen 2026-12-08)
 Master password: ********
 Working folder: /home/kali/projects/site

  1) Claude      (last used here: "adams-pro")
  2) Codex       (last used here: "work-api")
  3) Team        (Claude + Codex)
  4) Manage logins
  5) Manage devices
  q) Quit
```

- **Unknown device** → "New computer detected (hostname X). Name it?
  [Enter = hostname]" → saved in vault.
- Choosing Claude/Codex → list that tool's profiles (last-used-here first,
  marked) + "Add new login". Then launch the CLI interactively in the
  launch folder; extra args after `start.sh` are forwarded to the CLI.
- On CLI exit → re-encrypt profile, update device `lastProfile`, wipe temp.

### 7.4 Login vault

- One master password per stick. KDF: scrypt (N=2^17, r=8, p=1, 16-byte
  salt) → AES-256-GCM key. Each `.enc` file: magic + version + salt + nonce +
  ciphertext + tag. Wrong password = GCM auth failure → "wrong password".
- First run creates the vault (password entered twice). Menu option to change
  the master password (re-encrypt everything).
- `vault.enc` (JSON) holds:
  - `profiles[]`: `{id, tool: "claude"|"codex", name, kind:
    "subscription"|"apikey", createdAt, lastUsedAt, secret}` where `secret`
    is the API key or the Claude setup-token. Codex subscription credentials
    live in the profile home (below).
  - `devices{}`: `{deviceId: {name, hostname, os, arch, firstSeen,
    lastSeen, lastProfile: {claude, codex, teamLead}}}`.
- `profiles/<id>.enc`: encrypted tar of that profile's CLI home
  (`CODEX_HOME` / `CLAUDE_CONFIG_DIR`): auth files, settings, and session
  history — so each login keeps its own history across computers, like
  codex-portable. Caches/logs excluded to keep it small.
- **Add login**: Claude subscription → run `claude setup-token` in an
  isolated temp home, capture the token. Claude API key → paste
  `ANTHROPIC_API_KEY`. Codex subscription → `codex login` in temp
  `CODEX_HOME`, capture. Codex API key → paste, stored and provided via
  `codex login --with-api-key` into the temp home at launch (or env var).
- Manage logins: list, rename, delete (type name to confirm), test.
- **Crash safety**: session temp dirs live under one known host path
  (`bags-portable/sessions/<pid>-<rand>`); every launch wipes stale ones
  whose PID is gone. Ctrl+C / SIGTERM / window close handlers re-encrypt
  then wipe. Writes to `.enc` are atomic (write temp file + rename) so pulling
  the stick mid-write can't corrupt the vault; keep one `.bak` of `vault.enc`.

### 7.5 Device identity

- Device ID = sha256 of the OS machine ID (Linux `/etc/machine-id`, macOS
  `IOPlatformUUID`, Windows `MachineGuid` registry value), fallback hostname +
  MAC. Only the hash is stored, inside the encrypted vault.
- Manage devices: list (name, OS, last seen, last logins), rename, forget.

### 7.6 Team mode (Plan → Build → Review)

1. Pick a Claude profile and a Codex profile (defaults = last used here).
2. Ask **who leads** (default = last lead on this device). Lead = planner +
   reviewer; the other = builder.
3. User types the task (multi-line, or `@file` to load from a file).
4. **Plan**: lead runs headless, read-only (`claude -p --permission-mode plan`
   / `codex exec --sandbox read-only`) and writes a plan.
5. Plan shown to user: **Approve / Edit (opens $EDITOR) / Regenerate with
   feedback / Cancel**. This is the only required user stop.
6. **Build**: builder runs headless with write access in the work folder
   (`claude -p --permission-mode acceptEdits` / `codex exec --full-auto`),
   given the approved plan.
7. **Review**: lead gets the plan + the change set and must answer with a
   first line of `APPROVED` or `CHANGES_REQUESTED` + list.
8. Loop 6–7 until APPROVED or **3 build rounds** (configurable); then show a
   summary: verdict, files changed, final review notes.
- Change set: `git diff` if the folder is a git repo; otherwise the launcher
  snapshots file hashes before the build and reports added/modified/deleted
  files (builder may decide to offer `git init` instead).
- Transcript of every step saved to `<workfolder>/.bags-team/<timestamp>/`
  (plan.md, build-N.log, review-N.md, summary.md).
- Agent output streams live to the terminal with a header per step
  ("[Codex · building · round 2/3]").

### 7.7 Setup (`setup.sh` / `setup.bat`)

- Run once on any internet-connected computer. Downloads Node, Claude Code,
  and Codex for **all five targets**, pinned versions, verifies sha256,
  writes `runtime/manifest.json`.
- Re-running = update to the pinned versions in the app; `--update` option
  bumps pins to latest.
- Sources: Node from nodejs.org (+SHASUMS256); Codex from OpenAI's GitHub
  releases; Claude Code from Anthropic's official native-binary distribution
  (or npm package if needed). Exact URLs left to builder.

## 8. Decided by the user

- Option A (Node app + bootstraps); command name `start`.
- Device detection = OS/arch + remember each computer + suggest last login.
- Linux, Windows, macOS.
- Profiles can be subscription or API key; master-password encryption.
- Claude side = official CLI only.
- Work folder = folder the command is launched from.
- Team = Plan-Build-Review, lead chosen each time, user approves plan only.
- Pre-pack all OS runtimes; fresh start (no import).

## 9. My calls (correct me if wrong)

- Claude subscription profiles use `claude setup-token` (keychain workaround).
- Per-profile history is stored encrypted on the stick.
- Max 3 build/review rounds; transcripts in `.bags-team/`.
- Device list is inside the encrypted vault (hostnames are private).
- Linux arm64 included as a target since it's cheap.

## 10. Left to the builder

- Exact download URLs / version pins, archive formats per OS.
- Terminal UI library (or plain readline) — must work in cmd.exe,
  PowerShell, macOS Terminal, Linux terminals; no native modules.
- Exact CLI flags if they differ from the ones named above (verify against
  the pinned CLI versions).
- Test strategy: unit tests for vault crypto, device ID, profile round-trip;
  a fake-CLI harness for Team-mode orchestration.
