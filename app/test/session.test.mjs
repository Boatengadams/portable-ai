import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { Vault, setKdfCostForTests } from "../lib/vault.mjs";
import { openSession, cleanStaleSessions } from "../lib/session.mjs";

setKdfCostForTests(2 ** 10);
const tmp = () => fs.mkdtemp(path.join(os.tmpdir(), "bags-ses-"));

test("open/close round-trip with spaces in cache path", async () => {
  const v = await Vault.create(await tmp(), "password1");
  const p = v.addProfile({ tool: "codex", name: "w", kind: "subscription" });
  const cache = path.join(await tmp(), "cache with space");
  const s = await openSession(v, p, { cache });
  if (process.platform !== "win32") assert.equal((await fs.stat(s.home)).mode & 0o777, 0o700);
  assert.match(await fs.readFile(path.join(s.home, "config.toml"), "utf8"), /cli_auth_credentials_store = "file"/);
  await fs.writeFile(path.join(s.home, "auth.json"), "{\"a\":1}");
  await s.close();
  await s.close(); // idempotent
  await assert.rejects(fs.access(s.dir));
  assert.ok(v.profile(p.id).lastUsedAt);
  const s2 = await openSession(v, p, { cache });
  assert.equal(await fs.readFile(path.join(s2.home, "auth.json"), "utf8"), "{\"a\":1}");
  const toml = await fs.readFile(path.join(s2.home, "config.toml"), "utf8");
  assert.equal(toml.match(/cli_auth_credentials_store/g).length, 1);
  await s2.close({ save: false });
});

test("claude env isolates credentials", async () => {
  const v = await Vault.create(await tmp(), "password1");
  const sub = v.addProfile({ tool: "claude", name: "pro", kind: "subscription", secret: "sk-ant-oat01-T" });
  const key = v.addProfile({ tool: "claude", name: "api", kind: "apikey", secret: "sk-ant-api03-K" });
  process.env.ANTHROPIC_API_KEY = "host-key";
  const cache = await tmp();
  const s = await openSession(v, sub, { cache });
  const e = s.env();
  assert.equal(e.CLAUDE_CODE_OAUTH_TOKEN, "sk-ant-oat01-T");
  assert.equal(e.ANTHROPIC_API_KEY, undefined);
  assert.equal(e.CLAUDE_CONFIG_DIR, s.home);
  assert.equal(e.DISABLE_AUTOUPDATER, "1");
  const s2 = await openSession(v, key, { cache });
  assert.equal(s2.env().ANTHROPIC_API_KEY, "sk-ant-api03-K");
  assert.equal(s2.env().CLAUDE_CODE_OAUTH_TOKEN, undefined);
  delete process.env.ANTHROPIC_API_KEY;
  await s.close({ save: false });
  await s2.close({ save: false });
});

test("codex env", async () => {
  const v = await Vault.create(await tmp(), "password1");
  const p = v.addProfile({ tool: "codex", name: "w", kind: "apikey" });
  process.env.OPENAI_API_KEY = "host";
  const s = await openSession(v, p, { cache: await tmp() });
  assert.equal(s.env().CODEX_HOME, s.home);
  assert.equal(s.env().OPENAI_API_KEY, undefined);
  delete process.env.OPENAI_API_KEY;
  await s.close({ save: false });
});

test("stale session cleanup", async () => {
  const cache = await tmp();
  const dead = path.join(cache, "sessions", "999999-aaaaaa");
  const alive = path.join(cache, "sessions", `${process.pid}-bbbbbb`);
  const orphan = path.join(cache, "sessions", "x");
  for (const [d, pid] of [[dead, 999999], [alive, process.pid]]) {
    await fs.mkdir(path.join(d, "home"), { recursive: true });
    await fs.writeFile(path.join(d, "owner.json"), JSON.stringify({ pid }));
  }
  await fs.mkdir(orphan, { recursive: true });
  assert.equal(await cleanStaleSessions(cache), 2);
  await fs.access(alive);
  await assert.rejects(fs.access(dead));
});

test("SIGTERM saves and wipes", { skip: process.platform === "win32" }, async () => {
  const vdir = await tmp();
  const cache = await tmp();
  const child = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "session-child.mjs");
  const cp = spawn(process.execPath, [child, vdir, cache], { stdio: ["ignore", "pipe", "inherit"] });
  const info = await new Promise((resolve) => {
    let buf = "";
    cp.stdout.on("data", (d) => { buf += d; if (buf.includes("\n")) resolve(JSON.parse(buf.split("\n")[0])); });
  });
  cp.kill("SIGTERM");
  await new Promise((r) => cp.on("exit", r));
  await assert.rejects(fs.access(info.dir));
  const v = await Vault.open(vdir, "password1");
  const fresh = await tmp();
  assert.equal(await v.loadProfileHome(info.id, fresh), true);
  assert.equal(await fs.readFile(path.join(fresh, "auth.json"), "utf8"), "saved-on-signal");
});

test("windows: session folder is made private with icacls", async () => {
  const { makePrivate } = await import("../lib/session.mjs");
  const calls = [];
  await makePrivate("C:\\Users\\DELL\\AppData\\Local\\bags-portable\\sessions\\1-a", {
    platform: "win32",
    env: { USERNAME: "DELL", USERDOMAIN: "DESKTOP-1" },
    exec: async (cmd, args) => { calls.push([cmd, args]); },
  });
  assert.deepEqual(calls, [["icacls", ["C:\\Users\\DELL\\AppData\\Local\\bags-portable\\sessions\\1-a", "/inheritance:r", "/grant:r", "DESKTOP-1\\DELL:(OI)(CI)F", "/T", "/Q"]]]);
});

test("linux: makePrivate uses chmod 700", async () => {
  const { makePrivate } = await import("../lib/session.mjs");
  const d = await tmp();
  await fs.chmod(d, 0o755);
  await makePrivate(d, { platform: "linux" });
  assert.equal((await fs.stat(d)).mode & 0o777, 0o700);
});

test("R6: stop hooks run first on SIGTERM", { skip: process.platform === "win32" }, async () => {
  const { spawn } = await import("node:child_process");
  const { fileURLToPath } = await import("node:url");
  const marker = path.join(await tmp(), "hook-ran");
  const child = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "hook-child.mjs");
  const cp = spawn(process.execPath, [child, marker], { stdio: ["ignore", "pipe", "inherit"] });
  await new Promise((r) => cp.stdout.once("data", r));
  cp.kill("SIGTERM");
  await new Promise((r) => cp.on("exit", r));
  assert.equal(await fs.readFile(marker, "utf8"), "stopped");
});
