// Tests for the deferred minor findings.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { Vault, setKdfCostForTests } from "../lib/vault.mjs";
import { openSession, recoverStaleSessions } from "../lib/session.mjs";
import { renameWithRetry } from "../lib/fsutil.mjs";
import { snapshotDir } from "../lib/team.mjs";
import { download } from "../setup.mjs";
import { statusCommand } from "../lib/agents.mjs";

setKdfCostForTests(2 ** 10);
const tmp = () => fs.mkdtemp(path.join(os.tmpdir(), "bags-min-"));
const here = path.dirname(fileURLToPath(import.meta.url));

test("pending profiles are never saved and are dropped on open", async () => {
  const d = await tmp();
  const v = await Vault.create(d, "password1");
  const p = v.addProfile({ tool: "claude", name: "half", kind: "subscription", pending: true });
  const s = await openSession(v, p, { cache: await tmp() });
  await s.close(); // like a Ctrl+C cleanup
  await assert.rejects(fs.access(path.join(d, "profiles", `${p.id}.enc`)));
  await v.save();
  assert.equal((await Vault.open(d, "password1")).profiles().length, 0);
  const ok = v.addProfile({ tool: "claude", name: "full", kind: "apikey", secret: "sk-ant-1" });
  assert.equal(ok.pending, undefined);
});

test("codex config: forced keys go top-level, table keys untouched", async () => {
  const d = await tmp();
  const v = await Vault.create(d, "password1");
  const p = v.addProfile({ tool: "codex", name: "w", kind: "subscription" });
  const home = await tmp();
  await fs.writeFile(path.join(home, "config.toml"), 'model = "x"\n\n[profiles.a]\ncli_auth_credentials_store = "keyring"\n');
  await v.saveProfileHome(p.id, home);
  const s = await openSession(v, p, { cache: await tmp() });
  const toml = await fs.readFile(path.join(s.home, "config.toml"), "utf8");
  const top = toml.split(/^\[/m)[0];
  assert.match(top, /^cli_auth_credentials_store = "file"$/m);
  assert.match(top, /^mcp_oauth_credentials_store = "file"$/m);
  assert.match(top, /^model = "x"$/m);
  assert.match(toml, /\[profiles\.a\]\ncli_auth_credentials_store = "keyring"/);
  await s.close({ save: false });
});

test("crash recovery re-saves a stale session's home after unlock", async () => {
  const d = await tmp();
  const v = await Vault.create(d, "password1");
  const p = v.addProfile({ tool: "codex", name: "w", kind: "subscription" });
  const cache = await tmp();
  const stale = path.join(cache, "sessions", "999999-aaaaaa");
  await fs.mkdir(path.join(stale, "home"), { recursive: true });
  await fs.writeFile(path.join(stale, "home", "auth.json"), "rotated-token");
  await fs.writeFile(path.join(stale, "owner.json"), JSON.stringify({ pid: 999999, profileId: p.id }));
  const orphan = path.join(cache, "sessions", "999998-bbbbbb");
  await fs.mkdir(path.join(orphan, "home"), { recursive: true });
  await fs.writeFile(path.join(orphan, "owner.json"), JSON.stringify({ pid: 999998, profileId: "gone" }));
  assert.equal(await recoverStaleSessions(v, cache), 1);
  await assert.rejects(fs.access(stale));
  await assert.rejects(fs.access(orphan));
  const out = await tmp();
  await v.loadProfileHome(p.id, out);
  assert.equal(await fs.readFile(path.join(out, "auth.json"), "utf8"), "rotated-token");
});

test("SIGTERM waits for the running agent before saving", { skip: process.platform === "win32" }, async () => {
  const vdir = await tmp();
  const cache = await tmp();
  const cp = spawn(process.execPath, [path.join(here, "fixtures", "agent-child.mjs"), vdir, cache], { stdio: ["ignore", "pipe", "inherit"] });
  const info = await new Promise((resolve) => {
    let buf = "";
    cp.stdout.on("data", (d) => { buf += d; if (buf.includes("\n")) resolve(JSON.parse(buf.split("\n")[0])); });
  });
  cp.kill("SIGTERM");
  await new Promise((r) => cp.on("exit", r));
  await assert.rejects(fs.access(info.dir));
  const v = await Vault.open(vdir, "password1");
  const out = await tmp();
  await v.loadProfileHome(info.id, out);
  assert.equal(await fs.readFile(path.join(out, "auth.json"), "utf8"), "written-by-agent-on-exit");
});

test("renameWithRetry survives transient EBUSY", async () => {
  let n = 0;
  const rename = async () => { n++; if (n < 3) { const e = new Error("busy"); e.code = "EBUSY"; throw e; } };
  await renameWithRetry("a", "b", { rename, delayMs: 1 });
  assert.equal(n, 3);
  const bad = async () => { const e = new Error("nope"); e.code = "ENOENT"; throw e; };
  await assert.rejects(renameWithRetry("a", "b", { rename: bad, delayMs: 1 }), /nope/);
});

test("snapshot detects changes without hashing contents", async () => {
  const d = await tmp();
  await fs.writeFile(path.join(d, "a"), "1");
  const a = await snapshotDir(d);
  await new Promise((r) => setTimeout(r, 20));
  await fs.writeFile(path.join(d, "a"), "22");
  const b = await snapshotDir(d);
  assert.notEqual(a.get("a"), b.get("a"));
});

test("download aborts a stalled connection", async () => {
  const server = http.createServer((_req, res) => { res.writeHead(200, { "content-length": "1000" }); res.write("x"); /* then stall */ });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${server.address().port}/f`;
  try {
    await assert.rejects(download(url, path.join(await tmp(), "f"), "t", { stallMs: 300 }), /stalled/i);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test("login status commands", () => {
  assert.deepEqual(statusCommand("claude", "/b/claude"), { cmd: "/b/claude", args: ["auth", "status", "--text"] });
  assert.deepEqual(statusCommand("codex", "/b/codex"), { cmd: "/b/codex", args: ["login", "status"] });
});
