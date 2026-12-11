// Tests for findings from the final review.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { Vault, VaultDamagedError, WrongPasswordError, VaultLockedError, setKdfCostForTests } from "../lib/vault.mjs";
import { decryptWithPassword } from "../lib/crypto.mjs";
import { runTeam } from "../lib/team.mjs";
import { extractTarGz } from "../lib/unpack.mjs";
import { sources } from "../lib/targets.mjs";
import { toolEnv } from "../lib/runtime.mjs";

setKdfCostForTests(2 ** 10);
const tmp = () => fs.mkdtemp(path.join(os.tmpdir(), "bags-fix-"));

async function vaultWithBackup() {
  const d = await tmp();
  const v = await Vault.create(d, "password1");
  v.addProfile({ tool: "claude", name: "a", kind: "apikey", secret: "sk-ant-1" });
  await v.save();
  await v.save();
  return d;
}

test("#1 missing vault.enc with backup is recoverable, not treated as new", async () => {
  const d = await vaultWithBackup();
  await fs.rm(path.join(d, "vault.enc"));
  assert.equal(await Vault.exists(d), false);
  const rec = await Vault.findRecovery(d);
  assert.ok(rec && rec.endsWith("vault.enc.bak"), String(rec));
  await Vault.restoreFrom(d, rec);
  assert.equal((await Vault.open(d, "password1")).profiles().length, 1);
});

test("#1 leftover tmp file from interrupted rename is recoverable", async () => {
  const d = await vaultWithBackup();
  await fs.rename(path.join(d, "vault.enc"), path.join(d, "vault.enc.tmp-abcd1234"));
  await fs.rm(path.join(d, "vault.enc.bak"));
  const rec = await Vault.findRecovery(d);
  assert.ok(rec && rec.includes("vault.enc.tmp-"));
  await Vault.restoreFrom(d, rec);
  await Vault.open(d, "password1");
});

test("#2 corrupted body with right password reports damage, wrong password still wrong", async () => {
  const d = await vaultWithBackup();
  const f = path.join(d, "vault.enc");
  const b = await fs.readFile(f);
  b[b.length - 1] ^= 1;
  await fs.writeFile(f, b);
  await assert.rejects(Vault.open(d, "password1"), (e) => e instanceof VaultDamagedError && e.hasBackup);
  await assert.rejects(Vault.open(d, "nope-nope"), WrongPasswordError);
  await Vault.restoreBackup(d);
  await Vault.open(d, "password1");
  const kept = (await fs.readdir(d)).filter((n) => n.startsWith("vault.enc.damaged-"));
  assert.equal(kept.length, 1, "damaged file kept aside");
});

test("#3 change password: old password opens nothing, homes rotated and readable", async () => {
  const d = await tmp();
  const v = await Vault.create(d, "password1");
  const p = v.addProfile({ tool: "codex", name: "w", kind: "subscription" });
  const home = await tmp();
  await fs.writeFile(path.join(home, "auth.json"), "tok");
  await v.saveProfileHome(p.id, home);
  await v.save();
  await v.save();
  const oldKey = v.profile(p.id).key;
  await v.changePassword("newpassword");
  await assert.rejects(decryptWithPassword(await fs.readFile(path.join(d, "vault.enc.bak")), "password1"), WrongPasswordError);
  await decryptWithPassword(await fs.readFile(path.join(d, "vault.enc.bak")), "newpassword");
  const v2 = await Vault.open(d, "newpassword");
  assert.notEqual(v2.profile(p.id).key, oldKey);
  const out = await tmp();
  assert.equal(await v2.loadProfileHome(p.id, out), true);
  assert.equal(await fs.readFile(path.join(out, "auth.json"), "utf8"), "tok");
});

test("#4 vault lock: live lock blocks, dead pid lock is taken over, release removes", async () => {
  const d = await tmp();
  await Vault.create(d, "password1");
  const lock = await Vault.acquireLock(d, { deviceId: "dev1", hostname: "h" });
  await assert.rejects(Vault.acquireLock(d, { deviceId: "dev1", hostname: "h" }), VaultLockedError);
  const other = await assert.rejects(Vault.acquireLock(d, { deviceId: "dev2", hostname: "h2" }), (e) => e instanceof VaultLockedError && e.info.hostname === "h");
  void other;
  await lock.release();
  await fs.writeFile(path.join(d, ".lock"), JSON.stringify({ pid: 999999, deviceId: "dev1", hostname: "h" }));
  const l2 = await Vault.acquireLock(d, { deviceId: "dev1", hostname: "h" });
  await l2.release();
  await assert.rejects(fs.access(path.join(d, ".lock")));
  const l3 = await Vault.acquireLock(d, { deviceId: "dev1", hostname: "h" }, { force: true });
  await l3.release();
});

test("#untracked: files inside new directories reach the reviewer in git repos", async () => {
  const workdir = await tmp();
  execFileSync("git", ["init", "-q"], { cwd: workdir });
  execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "init"], { cwd: workdir });
  const calls = [];
  const runAgent = async (id, phase, prompt) => {
    calls.push({ phase, prompt });
    if (phase === "build") {
      await fs.mkdir(path.join(workdir, "src"));
      await fs.writeFile(path.join(workdir, "src", "hello.py"), "print('hello')");
    }
    return { text: phase === "review" ? "APPROVED" : "ok", code: 0 };
  };
  const ui = { print() {} };
  await runTeam({ task: "t", workers: [{ id: "claude-a", tool: "claude", label: "Claude·a" }], leadId: "claude-a", runAgent, ui, workdir });
  const review = calls.find((c) => c.phase === "review").prompt;
  assert.match(review, /src\/hello\.py/);
  assert.match(review, /print\('hello'\)/);
  assert.doesNotMatch(review, /\.bags-team/);
});

test("#5 codex uses the official package layout", () => {
  const s = sources("linux-x64", { claudeVersion: "1.0.0", codexVersion: "0.176.0" });
  assert.equal(s.codex.assetName, "codex-package-x86_64-unknown-linux-musl.tar.gz");
  const w = sources("win32-x64", { claudeVersion: "1.0.0", codexVersion: "0.176.0" });
  assert.equal(w.codex.assetName, "codex-package-x86_64-pc-windows-msvc.tar.gz");
});

test("#5 extractTarGz turns symlinks into file copies", { skip: process.platform === "win32" }, async () => {
  const src = await tmp();
  await fs.mkdir(path.join(src, "lib"));
  await fs.writeFile(path.join(src, "lib", "libx.so.1.2"), "ELF");
  await fs.symlink("libx.so.1.2", path.join(src, "lib", "libx.so.1"));
  const tgz = path.join(await tmp(), "p.tar.gz");
  execFileSync("tar", ["-czf", tgz, "-C", src, "lib"]);
  const out = await tmp();
  const files = await extractTarGz(await fs.readFile(tgz), out);
  assert.deepEqual(files.sort(), ["lib/libx.so.1", "lib/libx.so.1.2"]);
  assert.equal(await fs.readFile(path.join(out, "lib", "libx.so.1"), "utf8"), "ELF");
  assert.equal((await fs.lstat(path.join(out, "lib", "libx.so.1"))).isSymbolicLink(), false);
});

test("#5 codex env gets codex-path on PATH", async () => {
  const root = await tmp();
  await fs.mkdir(path.join(root, "bin"));
  await fs.mkdir(path.join(root, "codex-path"));
  const bin = path.join(root, "bin", "codex");
  const env = toolEnv("codex", bin, { PATH: "/usr/bin" });
  assert.equal(env.PATH.split(path.delimiter)[0], path.join(root, "codex-path"));
  assert.equal(toolEnv("claude", "/x/claude", { PATH: "/usr/bin" }).PATH, "/usr/bin");
});
