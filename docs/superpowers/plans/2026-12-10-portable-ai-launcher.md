# BAGS Portable AI Launcher Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A USB-portable launcher (`sh start.sh` / `start.bat`) that detects the host, unlocks an encrypted login vault, and runs Claude Code, Codex, or a Claude+Codex Plan→Build→Review team in the launch folder.

**Architecture:** Thin POSIX-sh / batch bootstraps extract a pinned portable Node.js from the stick into a host cache and run `app/main.mjs`. The Node app (ESM, zero npm dependencies) extracts the CLI binaries the same way, keeps all logins/devices in an AES-256-GCM vault on the stick, decrypts one profile's CLI home into a private host temp dir per session, and re-encrypts it on exit.

**Tech Stack:** Node.js 24 (built-ins only: `node:crypto`, `node:zlib`, `node:readline`, `node:child_process`, `node:test`), POSIX sh, Windows batch, system `tar` (present on Linux, macOS, Windows 10+).

**Spec:** `docs/superpowers/specs/2026-12-10-portable-ai-launcher-design.md`

## Global Constraints

- Stick filesystem is exFAT: nothing on it is executed on Linux/macOS; no symlinks written to it; file names case-insensitive.
- Linux/macOS entry is `sh start.sh` (never `./start.sh`); Windows entry is `start.bat`. `.sh` files use LF, `.bat` files use CRLF.
- Targets exactly: `linux-x64`, `linux-arm64`, `darwin-x64`, `darwin-arm64`, `win32-x64`. Anything else → clear "unsupported" error.
- No npm dependencies, no native modules. Node built-ins only.
- Never write to host `~/.claude`, `~/.codex`, keychain, or global npm. Every CLI run sets `CLAUDE_CONFIG_DIR` / `CODEX_HOME` to a session temp dir and `DISABLE_AUTOUPDATER=1` for Claude.
- Host cache root: Linux `${XDG_CACHE_HOME:-$HOME/.cache}/bags-portable`, macOS `$HOME/Library/Caches/bags-portable`, Windows `%LOCALAPPDATA%\bags-portable`. Session dirs under `<cache>/sessions/`, mode 0700.
- KDF scrypt N=2^17, r=8, p=1, salt 16 bytes, `maxmem` 256 MiB; cipher AES-256-GCM, 12-byte nonce.
- Team mode: max 3 build rounds; transcripts in `<workdir>/.bags-team/<YYYYMMDD-HHMMSS>/`.
- Pins: Node `24.22.2`; Claude Code and Codex versions resolved at setup time and recorded in `runtime/manifest.json` (source of truth at runtime).
- The folder is not a git repo; do not `git init` the stick or commit unless the user asks. A task's checkpoint is its tests passing.
- Tests run with host Node ≥ 22: `node --test "app/test/**/*.test.mjs"` from the `BAGS/` root.

## Review Focus

1. **Wrong master password or a vault damaged by pulling the stick mid-write** → "Wrong password" (3 tries) or "vault damaged — restore from backup? [y/N]"; never overwrites `vault.enc` with an empty vault. (Tests in Task 4.)
2. **Ctrl+C / terminal closed while an agent runs, or a hard crash** → profile re-encrypted and temp wiped on signal; on crash, next launch deletes session dirs whose PID is dead. (Tests in Task 7.)
3. **Paths with spaces** (stick at `/run/media/kali/MY DRIVE`, Windows user `C:\Users\Kofi Mensah`, workdir with spaces) → everything launches. (Tests in Tasks 6 and 7; manual check in Task 10.)
4. **Setup never run, or run without this host's target** → message naming `sh setup.sh` / `setup.bat` and the missing target; no stack trace. (Test in Task 6.)
5. **Reviewer ignores the APPROVED / CHANGES_REQUESTED format** → treated as CHANGES_REQUESTED, loop still stops at 3 rounds, summary says the verdict was unclear. (Test in Task 9.)

---

## File Structure

```text
BAGS/
├── start.sh  start.bat          # bootstraps (Task 6)
├── setup.sh  setup.bat          # setup bootstraps (Task 5)
├── README.md                    # Task 10
├── app/
│   ├── main.mjs                 # entry: menus, wiring (Task 8, 9)
│   ├── setup.mjs                # download + pack runtimes (Task 5)
│   ├── lib/
│   │   ├── platform.mjs         # target + cache dirs (Task 1)
│   │   ├── crypto.mjs           # envelope encrypt/decrypt (Task 2)
│   │   ├── archive.mjs          # dir <-> buffer (Task 3)
│   │   ├── fsutil.mjs           # atomicWrite, rmrf (Task 3)
│   │   ├── vault.mjs            # Vault class (Task 4)
│   │   ├── device.mjs           # device identity (Task 4)
│   │   ├── targets.mjs          # per-target download names (Task 5)
│   │   ├── runtime.mjs          # ensureBinary (Task 6)
│   │   ├── session.mjs          # open/close profile sessions (Task 7)
│   │   ├── agents.mjs           # CLI command builders (Task 7)
│   │   ├── ui.mjs               # prompts/menus (Task 8)
│   │   ├── logins.mjs           # add-login flows (Task 8)
│   │   └── team.mjs             # Plan/Build/Review engine (Task 9)
│   └── test/                    # *.test.mjs, fixtures/
├── runtime/                     # produced by setup (gitignored-equivalent)
└── vault/                       # produced at first run
```

---

### Task 1: Platform detection and cache paths

**Files:**
- Create: `app/lib/platform.mjs`, `app/test/platform.test.mjs`, `app/package.json` (`{"type":"module","private":true}`)

**Interfaces:**
- Produces:
  - `detectTarget(platform = process.platform, arch = process.arch): "linux-x64"|"linux-arm64"|"darwin-x64"|"darwin-arm64"|"win32-x64"` — throws `UnsupportedPlatformError` (exported, `.message` contains the platform/arch) otherwise.
  - `cacheRoot(env = process.env, platform = process.platform, home = os.homedir()): string` — per Global Constraints; honors `BAGS_CACHE` override first.
  - `bagsRoot(): string` — `process.env.BAGS_ROOT` or the dir two levels above `app/lib`.

- [ ] **Step 1: Write failing tests** — `detectTarget("linux","x64") === "linux-x64"`, `("darwin","arm64") → "darwin-arm64"`, `("win32","x64") → "win32-x64"`, `("win32","arm64")` throws `UnsupportedPlatformError`, `("freebsd","x64")` throws; `cacheRoot({XDG_CACHE_HOME:"/x"},"linux","/h") === "/x/bags-portable"`, `cacheRoot({},"linux","/h") === "/h/.cache/bags-portable"`, `cacheRoot({},"darwin","/h") === "/h/Library/Caches/bags-portable"`, `cacheRoot({LOCALAPPDATA:"C:\\L"},"win32","C:\\U")` ends with `bags-portable` and starts with `C:\\L`; `cacheRoot({BAGS_CACHE:"/o"},"linux","/h") === "/o"`.
- [ ] **Step 2: Run** `node --test "app/test/**/*.test.mjs"` → FAIL (module not found).
- [ ] **Step 3: Implement** `app/lib/platform.mjs` (use `path.win32.join` when platform is `win32`).
- [ ] **Step 4: Run tests** → PASS.

---

### Task 2: Encryption envelope

**Files:**
- Create: `app/lib/crypto.mjs`, `app/test/crypto.test.mjs`

**Interfaces:**
- Produces:
  - `encryptWithPassword(plain: Buffer, password: string): Promise<Buffer>`
  - `decryptWithPassword(blob: Buffer, password: string): Promise<Buffer>` — throws `WrongPasswordError` on GCM auth failure, `CorruptFileError` on bad magic/version/length.
  - `encryptWithKey(plain: Buffer, key: Buffer /*32 bytes*/): Buffer`, `decryptWithKey(blob: Buffer, key: Buffer): Buffer` — same errors (`WrongPasswordError` means wrong key).
  - `randomKey(): Buffer` (32 bytes)
- Format (fixed): `"BAGS"`(4) | version `0x01`(1) | kdf (1: `0`=raw key, `1`=scrypt) | salt(16, zeros when raw) | nonce(12) | tag(16) | ciphertext. Header bytes 0..33 are passed as GCM AAD.

- [ ] **Step 1: Write failing tests** — password round-trip; wrong password rejects with `WrongPasswordError`; key round-trip; wrong key rejects; flipping one ciphertext byte → `WrongPasswordError`; `Buffer.from("nope")` → `CorruptFileError`; blob truncated to 20 bytes → `CorruptFileError`; two encryptions of the same plaintext differ; `blob.subarray(0,4).toString() === "BAGS"` and `blob[5] === 1` for password mode.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement** using `crypto.scrypt` (promisified) with the Global Constraints parameters and `createCipheriv("aes-256-gcm")` + `setAAD(header)`.
- [ ] **Step 4: Run** → PASS.

---

### Task 3: Directory archive and safe file writes

**Files:**
- Create: `app/lib/archive.mjs`, `app/lib/fsutil.mjs`, `app/test/archive.test.mjs`

**Interfaces:**
- Produces:
  - `packDir(dir: string, { exclude?: (relPath: string, isDir: boolean) => boolean }): Promise<Buffer>` — gzip of a simple stream: per entry `u16 pathLen | utf8 relPath ("/" separators) | u32 mode | u64 size | data`; directories entries with size 0 and mode having `0o040000`. Skips symlinks.
  - `unpackDir(buf: Buffer, dir: string): Promise<void>` — rejects any entry whose resolved path escapes `dir` (`..`, absolute, drive letters) with `UnsafeArchiveError`.
  - `DEFAULT_HOME_EXCLUDE: (rel, isDir) => boolean` — excludes top-level or nested dirs named `cache`, `Cache`, `logs`, `log`, `tmp`, `statsig`, `shell-snapshots`, and files > 25 MiB.
  - `atomicWrite(file: string, data: Buffer): Promise<void>` — writes `file.tmp-<rand>`, fsyncs, renames over `file`.
  - `rmrf(p: string): Promise<void>` — `fs.rm(p,{recursive:true,force:true,maxRetries:3})`.

- [ ] **Step 1: Write failing tests** — round-trip of a tree with nested dirs, a file named `my file.json`, a UTF-8 name `ɛkɔm.txt`, and an empty dir; contents and (on POSIX) mode 0600 preserved; exclude drops `cache/x`; a hand-built archive with `../evil` throws `UnsafeArchiveError` and writes nothing outside; `atomicWrite` leaves no `*.tmp-*` files and replaces content.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** → PASS.

---

### Task 4: Vault and device identity

**Files:**
- Create: `app/lib/vault.mjs`, `app/lib/device.mjs`, `app/test/vault.test.mjs`, `app/test/device.test.mjs`

**Interfaces:**
- Consumes: Task 2 crypto, Task 3 `packDir`/`unpackDir`/`atomicWrite`.
- Produces (`vault.mjs`):
  - `Vault.exists(vaultDir): Promise<boolean>`
  - `Vault.create(vaultDir, password): Promise<Vault>`
  - `Vault.open(vaultDir, password): Promise<Vault>` — throws `WrongPasswordError`, or `VaultDamagedError` (`.hasBackup: boolean`) when `vault.enc` is corrupt.
  - `Vault.restoreBackup(vaultDir): Promise<void>` — copies `vault.enc.bak` over `vault.enc`.
  - `vault.save(): Promise<void>` — copies current `vault.enc` to `vault.enc.bak`, then `atomicWrite`.
  - `vault.changePassword(newPassword): Promise<void>`
  - `vault.profiles(tool?: "claude"|"codex"): Profile[]` sorted by `lastUsedAt` desc
  - `vault.addProfile({tool, name, kind, secret?}): Profile` — `id` = 12 hex chars random; per-profile `key` (base64 of `randomKey()`) stored in the index; rejects duplicate `(tool,name)` case-insensitively with `DuplicateNameError`.
  - `vault.renameProfile(id, name)`, `vault.deleteProfile(id): Promise<void>` (also removes `profiles/<id>.enc`)
  - `vault.saveProfileHome(id, dir): Promise<void>` / `vault.loadProfileHome(id, dir): Promise<boolean>` (false if no home saved yet) — uses `DEFAULT_HOME_EXCLUDE` and the profile key.
  - `vault.device(deviceId): Device|undefined`, `vault.upsertDevice(deviceId, {name?, hostname, os, arch}): Device` (sets `firstSeen` once, `lastSeen` now), `vault.setLastProfile(deviceId, slot: "claude"|"codex"|"teamLead", value)`, `vault.renameDevice`, `vault.forgetDevice`, `vault.devices(): Device[]`
  - Types: `Profile = {id, tool, name, kind: "subscription"|"apikey", secret?: string, key: string, createdAt, lastUsedAt}`; `Device = {id, name, hostname, os, arch, firstSeen, lastSeen, lastProfile: {claude?, codex?, teamLead?}}`. Timestamps are ISO strings.
- Produces (`device.mjs`):
  - `readMachineId(platform = process.platform, exec = execFileSync): string|null` — Linux `/etc/machine-id` then `/var/lib/dbus/machine-id`; macOS parse `IOPlatformUUID` from `ioreg -rd1 -c IOPlatformExpertDevice`; Windows parse `MachineGuid` from `reg query HKLM\SOFTWARE\Microsoft\Cryptography /v MachineGuid`.
  - `getDeviceInfo(): {id, hostname, os, arch}` — `id` = first 16 hex of sha256(machineId or `hostname|firstNonInternalMac`).

- [ ] **Step 1: Write failing vault tests** (use `fs.mkdtemp` dirs; set scrypt via an exported test hook `setKdfCostForTests(N)` with N=2^10 to keep tests fast — production default stays 2^17): create→add 2 profiles→save→open with right password sees both; open with wrong password → `WrongPasswordError`; overwrite `vault.enc` with 10 random bytes → `VaultDamagedError` with `hasBackup === true`, `restoreBackup` then open succeeds; duplicate name → `DuplicateNameError`; `saveProfileHome` then `loadProfileHome` into a fresh dir round-trips `auth.json`; `deleteProfile` removes its `.enc`; `changePassword` → old password fails, new works, profile homes still decrypt; `upsertDevice` twice keeps `firstSeen`, updates `lastSeen`; `setLastProfile` persists across save/open.
- [ ] **Step 2: Write failing device tests** — `readMachineId("darwin", fakeExec)` returns the UUID from a fixture `ioreg` output `"IOPlatformUUID" = "ABCD-1234"`; `readMachineId("win32", fakeExec)` parses `    MachineGuid    REG_SZ    1111-2222`; `getDeviceInfo().id` matches `/^[0-9a-f]{16}$/` and is stable across two calls.
- [ ] **Step 3: Run** → FAIL.
- [ ] **Step 4: Implement both modules.** Vault index JSON shape: `{version:1, profiles:[...], devices:{...}}`. Directory layout: `vaultDir/vault.enc`, `vaultDir/vault.enc.bak`, `vaultDir/profiles/<id>.enc`.
- [ ] **Step 5: Run** → PASS.

---

### Task 5: Setup — download and pack runtimes for all targets

**Files:**
- Create: `app/lib/targets.mjs`, `app/setup.mjs`, `setup.sh`, `setup.bat`, `app/test/targets.test.mjs`, `app/test/setup.test.mjs`

**Interfaces:**
- Consumes: Task 1 `detectTarget`, `cacheRoot`; Task 3 `atomicWrite`.
- Produces:
  - `targets.mjs`: `TARGETS` (the five), `NODE_VERSION = "24.22.2"`, and `sources(target, {claudeVersion, codexVersion})` → `{node: {url, archiveName, shasumsUrl}, claude: {url, manifestUrl, platformKey, binaryName}, codex: {assetName, binaryInArchive, binaryName}}` using this table:

    | target | node archive | claude platform | codex asset |
    |---|---|---|---|
    | linux-x64 | `node-v{V}-linux-x64.tar.gz` | `linux-x64` | `codex-x86_64-unknown-linux-musl.tar.gz` |
    | linux-arm64 | `node-v{V}-linux-arm64.tar.gz` | `linux-arm64` | `codex-aarch64-unknown-linux-musl.tar.gz` |
    | darwin-x64 | `node-v{V}-darwin-x64.tar.gz` | `darwin-x64` | `codex-x86_64-apple-darwin.tar.gz` |
    | darwin-arm64 | `node-v{V}-darwin-arm64.tar.gz` | `darwin-arm64` | `codex-aarch64-apple-darwin.tar.gz` |
    | win32-x64 | `node-v{V}-win-x64.zip` | `win32-x64` (`claude.exe`) | `codex-x86_64-pc-windows-msvc.exe.zip` |

    Node base `https://nodejs.org/dist/v{V}/` + `SHASUMS256.txt`. Claude base `https://downloads.claude.ai/claude-code-releases/{ver}/{platform}/claude[.exe]`, checksum from `{ver}/manifest.json` `.platforms[platform].checksum`; version from `…/claude-code-releases/stable` when not given. Codex from GitHub release `rust-v{ver}` (latest via `https://api.github.com/repos/openai/codex/releases/latest`), checksum from the asset's `digest` field (`sha256:<hex>`); the binary inside the archive is named like the asset without `.tar.gz`/`.zip`.
  - `setup.mjs` CLI: `node app/setup.mjs [--targets a,b] [--claude-version X] [--codex-version Y]`. Output layout:
    - `runtime/node/<target>.tar.gz` (win32: `.zip`), unchanged from nodejs.org
    - `runtime/node/VERSION` (plain `24.22.2`)
    - `runtime/claude/<target>.gz`, `runtime/codex/<target>.gz` — gzip of the single binary
    - `runtime/manifest.json`: `{node:{version}, claude:{version}, codex:{version}, files:{"claude/linux-x64.gz":{sha256OfFile, sha256OfBinary, binaryName}, ...}}`
  - Version choice: explicit flags win; else if `runtime/manifest.json` exists, reuse its versions (pinned); else, or with `--update`, resolve latest (Claude `stable`, Codex latest release).
  - Skips a file whose recorded `sha256OfFile` already matches (re-runs are cheap). Downloads to `<cache>/setup-dl/` (host disk), never runs downloaded binaries except nothing at all.
  - `setup.sh`: if host `node` ≥ 22 exists use it; else download this host's Node archive with `curl`, verify with `SHASUMS256.txt`, extract to `<cache>/node-<V>-<target>/`; then `exec node app/setup.mjs "$@"`. `setup.bat`: same with `curl.exe` and `tar.exe` (Windows 10+).

- [ ] **Step 1: Write failing tests** — `sources("win32-x64",{claudeVersion:"2.1.332",codexVersion:"0.176.0"}).codex.assetName === "codex-x86_64-pc-windows-msvc.exe.zip"`, `.claude.url` ends with `/2.1.332/win32-x64/claude.exe`, node url ends with `node-v24.22.2-win-x64.zip`; every target in `TARGETS` returns defined fields. In `setup.test.mjs`, test the exported pure helper `verifySha256(buf, hex)` (throws `ChecksumError` on mismatch) and `parseShasums(text, fileName)`.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement** `targets.mjs`, `setup.mjs` (use global `fetch`, stream to disk, system `tar -xzf`/`tar -xf` into a temp dir to pull the codex binary out), `setup.sh`, `setup.bat` (CRLF).
- [ ] **Step 4: Run tests** → PASS.
- [ ] **Step 5: Real run** on this Kali host: `sh setup.sh` from `BAGS/`. Expected: five entries under each of `runtime/node`, `runtime/claude`, `runtime/codex`; `runtime/manifest.json` lists 15 files; total size ~2.5–3 GB (`du -sh runtime`). Re-run prints "up to date" for every file and finishes in seconds.

---

### Task 6: Bootstraps and binary extraction

**Files:**
- Create: `start.sh`, `start.bat`, `app/lib/runtime.mjs`, `app/test/runtime.test.mjs`, minimal `app/main.mjs` (prints target + `BAGS_ROOT` and exits; replaced in Task 8)

**Interfaces:**
- Consumes: Task 1, Task 3 `rmrf`, `runtime/manifest.json` from Task 5.
- Produces:
  - `ensureBinary(tool: "claude"|"codex", { root = bagsRoot(), cache = cacheRoot(), target = detectTarget() } = {}): Promise<string>` — absolute path to an executable in `<cache>/bin/<tool>-<version>-<target>/<binaryName>`; extracts (gunzip stream → temp file → chmod 0755 → rename) only if missing or its sha256 ≠ `sha256OfBinary`. Throws `RuntimeMissingError` with message `Runtime for <tool> on <target> is missing. Run "sh setup.sh" (or setup.bat on Windows) on a computer with internet.` when manifest or file absent.
  - `start.sh`: resolves its own dir (symlink-safe, like codex-portable), maps `uname -s/-m` to the target, reads `runtime/node/VERSION`, extracts `runtime/node/<target>.tar.gz` with `--strip-components=1` into `<cache>/node-<V>-<target>` via a temp dir + `mv` if `bin/node` is missing, exports `BAGS_ROOT` and `BAGS_CACHE`, then `exec "$NODE" "$BAGS_ROOT/app/main.mjs" "$@"`. Missing runtime → the same setup message, exit 1. All variables quoted.
  - `start.bat`: `setlocal`, `%~dp0` root, AMD64 only, `%LOCALAPPDATA%\bags-portable`, `tar -xf "...\win32-x64.zip" --strip-components=1 -C "<tmp>"`, `move` into place, `"<node>\node.exe" "%BAGS_ROOT%app\main.mjs" %*`. CRLF.

- [ ] **Step 1: Write failing tests** — with a fixture root containing a manifest and `claude/linux-x64.gz` gzipping a small shell script: `ensureBinary("claude",{root,cache,target:"linux-x64"})` returns a path that exists, is mode 0755, content matches; second call doesn't rewrite (mtime unchanged); corrupting the cached binary triggers re-extraction; missing manifest → `RuntimeMissingError` whose message includes `sh setup.sh`; a fixture root whose path contains a space (`"stick dir"`) works.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement** `runtime.mjs`, `start.sh`, `start.bat`, placeholder `main.mjs`.
- [ ] **Step 4: Run tests** → PASS.
- [ ] **Step 5: Real run:** `sh /run/media/kali/BAGSGRAPHIC/BAGS/start.sh` from `/tmp` → prints `linux-x64`. Then `BAGS_CACHE="$(mktemp -d)/with space" sh start.sh` → same.

---

### Task 7: Sessions and agent commands

**Files:**
- Create: `app/lib/session.mjs`, `app/lib/agents.mjs`, `app/test/session.test.mjs`, `app/test/agents.test.mjs`

**Interfaces:**
- Consumes: Task 3 `rmrf`, Task 4 `Vault`/`Profile`, Task 6 `ensureBinary`.
- Produces (`session.mjs`):
  - `openSession(vault, profile, { cache = cacheRoot() }): Promise<Session>` — creates `<cache>/sessions/<pid>-<6hex>/home` (0700), writes `owner.json {pid, profileId, startedAt}`, calls `vault.loadProfileHome`; for codex writes/merges `home/config.toml` to contain `cli_auth_credentials_store = "file"`.
  - `Session = { dir, home, profile, env(): Record<string,string>, close({ save = true } = {}): Promise<void> }` — `env()` = `process.env` plus: claude → `CLAUDE_CONFIG_DIR=home`, `DISABLE_AUTOUPDATER=1`, and `CLAUDE_CODE_OAUTH_TOKEN=secret` (subscription) or `ANTHROPIC_API_KEY=secret` (apikey), deleting any inherited `ANTHROPIC_API_KEY`/`CLAUDE_CODE_OAUTH_TOKEN` first; codex → `CODEX_HOME=home`, deleting inherited `OPENAI_API_KEY`. `close` saves the home to the vault (if `save`), sets `lastUsedAt`, `vault.save()`, then `rmrf(dir)`; idempotent.
  - `cleanStaleSessions(cache): Promise<number>` — removes session dirs whose `owner.json` pid is not alive (`process.kill(pid,0)` → ESRCH) or which lack `owner.json`; returns count.
  - `installSignalCleanup(getSessions: () => Session[])` — on SIGINT/SIGTERM/SIGHUP (and Windows `SIGBREAK`): `await Promise.allSettled(sessions.map(s => s.close()))` then `process.exit(130)`. While a child CLI is in the foreground, SIGINT is ignored by the launcher (the child handles Ctrl+C); cleanup runs when the child exits.
- Produces (`agents.mjs`) — pure builders returning `{ cmd, args, stdinText? }`:
  - `interactiveCommand(tool, bin, extraArgs: string[])` → `{cmd: bin, args: extraArgs}`
  - `headlessCommand(tool, bin, { phase: "plan"|"build"|"review", workdir, outFile, prompt })`:
    - claude plan/review: `args ["-p","--permission-mode","plan","--output-format","text"]`, prompt via stdin
    - claude build: `["-p","--permission-mode","acceptEdits","--output-format","text"]`, prompt via stdin
    - codex plan/review: `["exec","--sandbox","read-only","--skip-git-repo-check","-C",workdir,"-o",outFile,"-"]`, prompt via stdin
    - codex build: same with `"workspace-write"`
  - Before implementing, verify with the pinned CLIs: `claude --help`, `codex exec --help` (that `-` reads stdin); adjust builders if flags differ and note it in the test.

- [ ] **Step 1: Write failing tests** — session: open → `home` exists with mode 0700 (POSIX) → write `home/auth.json` → `close()` → dir gone → reopen same profile → `auth.json` present; `env()` for claude subscription has `CLAUDE_CODE_OAUTH_TOKEN` and no inherited `ANTHROPIC_API_KEY` (set one in `process.env` in the test); codex `config.toml` contains `cli_auth_credentials_store = "file"`; `cleanStaleSessions` removes a dir with `owner.json {pid: 999999}` and keeps one with `process.pid`; a session dir under a cache path containing a space works; spawn a child Node process that opens a session and receives SIGTERM → its session dir is removed and the profile home was saved. Agents: exact arg arrays above for all 6 headless combos.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement both modules.**
- [ ] **Step 4: Run** → PASS.

---

### Task 8: Menus, login flows, main entry

**Files:**
- Create: `app/lib/ui.mjs`, `app/lib/logins.mjs`, `app/test/ui.test.mjs`, `app/test/logins.test.mjs`
- Modify: `app/main.mjs` (replace placeholder)

**Interfaces:**
- Consumes: Tasks 1, 4, 6, 7.
- Produces (`ui.mjs`, all take an injectable `io = {input, output}` for tests):
  - `ask(question, {default?}) : Promise<string>`, `askHidden(question): Promise<string>` (raw mode, echoes `*`, handles backspace; falls back to plain read when not a TTY), `confirm(question, defaultNo = true): Promise<boolean>`, `choose(title, items: {label, value, hint?}[], {defaultIndex?, allowQuit?}): Promise<value|null>` — numbered list, Enter = default, `q` = null, invalid input re-asks.
- Produces (`logins.mjs`):
  - `addLogin(vault, tool, { ui, runInteractive }): Promise<Profile|null>` — asks name and kind. Claude subscription: runs `claude setup-token` interactively in a throwaway session home, then asks the user to paste the token shown; accepts only strings starting with `sk-ant-`. Claude apikey: hidden prompt, must start with `sk-ant-`. Codex subscription: opens a session for the new profile, runs `codex login` interactively, requires `home/auth.json` to exist afterwards, then `close()`. Codex apikey: hidden prompt, runs `codex login --with-api-key` with the key on stdin in the session home, requires `auth.json`, `close()`. On any failure the profile is deleted and `null` returned with a message.
  - `runInteractive(cmd, args, {env, cwd, stdinText?}): Promise<number>` — `spawn` with `stdio: "inherit"` (or piped stdin when `stdinText`), resolves exit code; `shell: false`, so paths with spaces are safe.
- `main.mjs` flow (spec §7.3): `cleanStaleSessions` → header line `BAGS Portable AI · <OS> <arch> · device: "<name>"` → vault create (password twice, min 8 chars) or open (3 attempts; `VaultDamagedError` offers `restoreBackup`) → unknown device prompts for a name (default hostname) → main menu `1) Claude 2) Codex 3) Team 4) Manage logins 5) Manage devices 6) Change master password q) Quit`, each tool line hinting the last-used profile on this device → tool: `choose` profile (last-used-here first, plus "+ Add new login") → `openSession` → `ensureBinary` → `runInteractive(interactiveCommand(...), {cwd: process.cwd()})` forwarding `process.argv.slice(2)` → `close()` → `setLastProfile` → back to menu. Manage logins: list per tool, rename, delete (type the name to confirm), add. Manage devices: list (name, OS, last seen, last logins), rename, forget. Team (menu 3) calls `runTeamMenu` from Task 9; until then it prints "Team mode coming next".

- [ ] **Step 1: Write failing tests** — `choose` with input `"\n"` returns the default value, `"9\n2\n"` re-asks then returns item 2, `"q\n"` → null; `askHidden` with a non-TTY stream returns the line; `addLogin` for claude apikey with fake ui answers `["work","2","sk-ant-api03-x"]` creates a profile with `kind:"apikey"`; a key `"abc"` is rejected and re-asked; codex subscription where the fake `runInteractive` does not create `auth.json` → returns `null` and the vault has no new profile.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement** `ui.mjs`, `logins.mjs`, `main.mjs`.
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Manual check:** `sh start.sh` in a scratch folder → create vault → name device → add a Claude API-key or subscription login → launch Claude → `/exit` → `ls <cache>/sessions` is empty, `vault/profiles/` has one `.enc`, relaunch shows that login as last used here.

---

### Task 9: Team mode (Plan → Build → Review)

**Files:**
- Create: `app/lib/team.mjs`, `app/test/team.test.mjs`
- Modify: `app/main.mjs` (menu 3 → `runTeamMenu`)

**Interfaces:**
- Consumes: Tasks 7, 8.
- Produces:
  - `parseVerdict(text): {verdict: "APPROVED"|"CHANGES_REQUESTED", clear: boolean, notes: string}` — first non-empty line, trimmed, case-insensitive, may be wrapped in `**`/`#`; anything else → `CHANGES_REQUESTED`, `clear:false`, `notes` = whole text.
  - `snapshotDir(dir): Promise<Map<rel, sha256>>` (skips `.git`, `node_modules`, `.bags-team`); `diffSnapshots(before, after): {added, modified, deleted}`.
  - `describeChanges(workdir, before): Promise<string>` — git repo (`git -C workdir rev-parse --is-inside-work-tree` succeeds) → `git status --porcelain` + `git diff` (+ contents of untracked files), else snapshot diff plus contents of changed files; total capped at 200 KB with a "…truncated" marker.
  - `runTeam({ task, lead: "claude"|"codex", runAgent, ui, workdir, maxRounds = 3, now = new Date() }): Promise<{verdict, rounds, transcriptDir, verdictClear}>` where `runAgent(tool, phase, prompt): Promise<string>` returns the agent's final text. Flow: plan by lead → write `plan.md` → `ui.choose` Approve / Edit (`$EDITOR`/`notepad`, re-read file) / Regenerate with feedback / Cancel → loop rounds: build by other (`build-N.log`) → `describeChanges` → review by lead (`review-N.md`) → stop on APPROVED → after loop write `summary.md` (verdict, rounds, changed files, last review notes, note when verdict unclear). Cancel → returns `{verdict:"CANCELLED"}` and writes only `plan.md`.
  - Prompts (fixed copy, in `team.mjs` constants): plan prompt asks for a numbered step plan and "Do not modify files."; build prompt includes the approved plan and, from round 2, the reviewer's notes; review prompt includes plan + change description and requires the first line to be exactly `APPROVED` or `CHANGES_REQUESTED`, followed by a list of required fixes.
  - `runTeamMenu(vault, device, ui)` — choose a Claude profile and a Codex profile (defaults = last used here), choose lead (default `lastProfile.teamLead`), read task (multi-line until a line with only `.`, or `@path` to load a file), open both sessions, build `runAgent` from `headlessCommand` (stream child stdout to the terminal under a header `[<Tool> · <phase> · round n/3]` and tee to the transcript; for codex read the final text from `outFile`), run, close both sessions, save `teamLead`.

- [ ] **Step 1: Write failing tests** (fake `runAgent`, fake ui, temp workdir) — `parseVerdict("**APPROVED**\nok").verdict === "APPROVED"`; `parseVerdict("Looks good to me")` → CHANGES_REQUESTED, `clear:false`; happy path: approve plan, reviewer approves in round 1 → `rounds === 1`, files `plan.md`, `build-1.log`, `review-1.md`, `summary.md` exist under `.bags-team/<stamp>/`; reviewer requests changes twice then approves → `rounds === 3`, round-2 build prompt contains round-1 review notes; reviewer always rambles → stops at 3, `verdictClear === false`, summary mentions unclear verdict; Cancel at plan → no build calls; lead `codex` → plan/review calls go to `"codex"`, build to `"claude"`; non-git workdir: fake build writes `new.txt` → review prompt contains `added: new.txt`.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement** `team.mjs` and wire menu 3.
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Manual check** in a scratch git repo with a real Claude and Codex profile: task "add a hello.py that prints hello"; approve plan; expect a summary with verdict and `hello.py` created.

---

### Task 10: Docs and end-to-end verification

**Files:**
- Create: `README.md`

- [ ] **Step 1: Write README** — what it is; `sh setup.sh` once; daily use `sh start.sh` / `start.bat`; menu walkthrough; Team mode; where logins live and the security model (master password, no recovery, temp decrypt on host, crash cleanup); disk usage (~3 GB); troubleshooting (setup missing for target, wrong password, restore backup, macOS "cannot be opened" → none expected since nothing is quarantined, run from Terminal).
- [ ] **Step 2: Full test suite:** `node --test "app/test/**/*.test.mjs"` → all PASS.
- [ ] **Step 3: E2E on this Kali machine:** run the Task 8 Step 5 and Task 9 Step 5 checks again from a workdir whose path contains a space; then check `ls ~/.claude ~/.codex` mtimes didn't change during the run (host untouched), and `find "$(cache)/sessions" -mindepth 1` is empty.
- [ ] **Step 4: Report** to the user what was verified on Linux and that Windows/macOS were tested only by unit tests (bootstraps need a real run on those OSes).
