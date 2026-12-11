// A session = one profile's CLI home decrypted into a private host temp dir for the duration of a run.
import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { cacheRoot } from "./platform.mjs";
import { rmrf, pidAlive } from "./fsutil.mjs";

const open = new Set();
export const activeSessions = () => [...open];

const CRED_VARS = ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN", "CLAUDE_CONFIG_DIR", "OPENAI_API_KEY", "CODEX_HOME", "CODEX_API_KEY"];

// Keep Codex credentials in files inside the session home (never the host keyring). Keys must be top-level TOML.
const CODEX_FORCED = { cli_auth_credentials_store: '"file"', mcp_oauth_credentials_store: '"file"' };
async function ensureCodexFileStore(home) {
  const f = path.join(home, "config.toml");
  let text = "";
  try { text = await fs.readFile(f, "utf8"); } catch { /* new */ }
  const m = /^\s*\[/m.exec(text);
  let top = m ? text.slice(0, m.index) : text;
  const rest = m ? text.slice(m.index) : "";
  for (const [k, v] of Object.entries(CODEX_FORCED)) {
    const re = new RegExp(`^\\s*${k}\\s*=.*$`, "m");
    top = re.test(top) ? top.replace(re, `${k} = ${v}`) : `${k} = ${v}\n${top}`;
  }
  if (rest && !top.endsWith("\n")) top += "\n";
  await fs.writeFile(f, top + rest, { mode: 0o600 });
}

const execFileP = promisify(execFile);

// Only the current user may read the session folder (it holds an unlocked login).
// Windows ignores Unix modes, so drop inherited permissions with icacls; Codex also requires this.
export async function makePrivate(dir, { platform = process.platform, env = process.env, exec = execFileP } = {}) {
  if (platform !== "win32") {
    await fs.chmod(dir, 0o700).catch(() => {});
    await fs.chmod(path.join(dir, "home"), 0o700).catch(() => {});
    return;
  }
  const user = env.USERDOMAIN ? `${env.USERDOMAIN}\\${env.USERNAME}` : env.USERNAME;
  try {
    await exec("icacls", [dir, "/inheritance:r", "/grant:r", `${user}:(OI)(CI)F`, "/T", "/Q"]);
  } catch { /* best effort: Codex runs with --no-daemon, which doesn't need this */ }
}

export async function openSession(vault, profile, { cache = cacheRoot() } = {}) {
  const dir = path.join(cache, "sessions", `${process.pid}-${crypto.randomBytes(3).toString("hex")}`);
  const home = path.join(dir, "home");
  await fs.mkdir(home, { recursive: true, mode: 0o700 });
  await makePrivate(dir);
  await fs.writeFile(path.join(dir, "owner.json"), JSON.stringify({ pid: process.pid, profileId: profile.id, startedAt: new Date().toISOString() }));
  try {
    await vault.loadProfileHome(profile.id, home);
    if (profile.tool === "codex") await ensureCodexFileStore(home);
  } catch (e) {
    await rmrf(dir);
    throw e;
  }
  let closed = false;
  const session = {
    dir, home, profile,
    env() {
      const env = { ...process.env };
      for (const k of CRED_VARS) delete env[k];
      if (profile.tool === "claude") {
        env.CLAUDE_CONFIG_DIR = home;
        env.DISABLE_AUTOUPDATER = "1";
        if (profile.kind === "subscription" && profile.secret) env.CLAUDE_CODE_OAUTH_TOKEN = profile.secret;
        if (profile.kind === "apikey" && profile.secret) env.ANTHROPIC_API_KEY = profile.secret;
      } else {
        env.CODEX_HOME = home;
      }
      return env;
    },
    async close({ save = true } = {}) {
      if (closed) return;
      closed = true;
      open.delete(session);
      try {
        if (save && vault.profile(profile.id) && !profile.pending) {
          await vault.saveProfileHome(profile.id, home);
          vault.touchProfile(profile.id);
          await vault.save();
        }
      } finally {
        await rmrf(dir);
      }
    },
  };
  open.add(session);
  return session;
}

export async function cleanStaleSessions(cache = cacheRoot()) {
  const root = path.join(cache, "sessions");
  let names;
  try { names = await fs.readdir(root); } catch { return 0; }
  let n = 0;
  for (const name of names) {
    const d = path.join(root, name);
    let owner = null;
    try { owner = JSON.parse(await fs.readFile(path.join(d, "owner.json"), "utf8")); } catch { /* none */ }
    if (owner && Number.isInteger(owner.pid) && pidAlive(owner.pid)) continue;
    await rmrf(d);
    n++;
  }
  return n;
}

// After the vault is unlocked: save the homes of sessions left by a crash (Codex may have rotated its tokens), then wipe them.
export async function recoverStaleSessions(vault, cache = cacheRoot()) {
  const root = path.join(cache, "sessions");
  let names;
  try { names = await fs.readdir(root); } catch { return 0; }
  let saved = 0;
  for (const name of names) {
    const d = path.join(root, name);
    let owner = null;
    try { owner = JSON.parse(await fs.readFile(path.join(d, "owner.json"), "utf8")); } catch { /* none */ }
    if (owner && Number.isInteger(owner.pid) && pidAlive(owner.pid)) continue;
    const p = owner && vault.profile(owner.profileId);
    if (p && !p.pending) {
      try { await vault.saveProfileHome(p.id, path.join(d, "home")); saved++; } catch { /* unreadable: just wipe */ }
    }
    await rmrf(d);
  }
  if (saved) await vault.save();
  return saved;
}

// The agent process currently attached to the terminal (if any).
let activeChild = null;
export function setChildActive(child) { activeChild = child || null; }

// Headless Team agents running in the background. On Ctrl+C / close they are stopped and awaited
// before session homes are saved, so refreshed tokens aren't lost.
const tracked = new Set();
export function trackChild(child) {
  tracked.add(child);
  const drop = () => tracked.delete(child);
  child.once("exit", drop);
  child.once("error", drop);
}
export function trackedChildren() { return [...tracked]; }
export async function stopTrackedChildren(sig = "SIGTERM") {
  await Promise.all([...tracked].map((c) => waitForChild(c, sig)));
}

function waitForChild(child, sig, ms = 5000) {
  return new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) return resolve();
    const t = setTimeout(() => { try { child.kill("SIGKILL"); } catch { /* gone */ } resolve(); }, ms);
    child.once("exit", () => { clearTimeout(t); resolve(); });
    try { child.kill(sig); } catch { clearTimeout(t); resolve(); }
  });
}

// Run before anything else on a signal (e.g. the Team split screen restores the terminal and stops the team).
const stopHooks = new Set();
export function addStopHook(fn) { stopHooks.add(fn); return () => stopHooks.delete(fn); }

let installed = false;
export function installSignalCleanup(getSessions = activeSessions) {
  if (installed) return;
  installed = true;
  let exiting = false;
  const handler = async (sig) => {
    if (sig === "SIGINT" && activeChild) return; // Ctrl+C belongs to the running agent
    if (exiting) return;
    exiting = true;
    for (const h of stopHooks) { try { h(sig); } catch { /* keep stopping */ } }
    // Let the agent finish writing (e.g. refreshed tokens) before its home is saved and wiped.
    const kids = [activeChild, ...tracked].filter(Boolean);
    await Promise.all(kids.map((c) => waitForChild(c, sig === "SIGINT" ? "SIGTERM" : sig)));
    if (process.stdout.isTTY) process.stdout.write("\nStopping — saving and locking logins…\n");
    await Promise.allSettled(getSessions().map((s) => s.close()));
    process.exit(130);
  };
  const sigs = ["SIGINT", "SIGTERM", "SIGHUP"];
  if (process.platform === "win32") sigs.push("SIGBREAK");
  for (const s of sigs) process.on(s, () => handler(s));
}
