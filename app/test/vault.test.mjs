import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { Vault, VaultDamagedError, DuplicateNameError, WrongPasswordError, setKdfCostForTests } from "../lib/vault.mjs";

setKdfCostForTests(2 ** 10);
const tmp = () => fs.mkdtemp(path.join(os.tmpdir(), "bags-vault-"));

test("create, add, save, open", async () => {
  const d = await tmp();
  assert.equal(await Vault.exists(d), false);
  const v = await Vault.create(d, "password1");
  v.addProfile({ tool: "claude", name: "adams-pro", kind: "subscription", secret: "sk-ant-oat01-x" });
  v.addProfile({ tool: "codex", name: "work", kind: "apikey" });
  await v.save();
  assert.equal(await Vault.exists(d), true);
  const v2 = await Vault.open(d, "password1");
  assert.equal(v2.profiles().length, 2);
  assert.equal(v2.profiles("claude")[0].secret, "sk-ant-oat01-x");
  assert.match(v2.profiles("codex")[0].id, /^[0-9a-f]{12}$/);
});

test("wrong password", async () => {
  const d = await tmp();
  await (await Vault.create(d, "password1")).save();
  await assert.rejects(Vault.open(d, "nope-nope"), WrongPasswordError);
});

test("damaged vault with backup restore", async () => {
  const d = await tmp();
  const v = await Vault.create(d, "password1");
  v.addProfile({ tool: "claude", name: "a", kind: "apikey", secret: "k" });
  await v.save();
  await v.save(); // creates .bak of the good file
  await fs.writeFile(path.join(d, "vault.enc"), crypto.randomBytes(10));
  await assert.rejects(Vault.open(d, "password1"), (e) => e instanceof VaultDamagedError && e.hasBackup === true);
  await Vault.restoreBackup(d);
  assert.equal((await Vault.open(d, "password1")).profiles().length, 1);
});

test("duplicate name rejected case-insensitively", async () => {
  const v = await Vault.create(await tmp(), "password1");
  v.addProfile({ tool: "claude", name: "Work", kind: "apikey", secret: "k" });
  assert.throws(() => v.addProfile({ tool: "claude", name: "work", kind: "apikey", secret: "k" }), DuplicateNameError);
  v.addProfile({ tool: "codex", name: "work", kind: "apikey" }); // other tool is fine
});

test("profile home round-trip, delete, change password", async () => {
  const d = await tmp();
  const v = await Vault.create(d, "password1");
  const p = v.addProfile({ tool: "codex", name: "w", kind: "subscription" });
  const home = await tmp();
  await fs.writeFile(path.join(home, "auth.json"), "{\"t\":1}");
  await v.saveProfileHome(p.id, home);
  await v.save();
  const fresh = await tmp();
  assert.equal(await v.loadProfileHome(p.id, fresh), true);
  assert.equal(await fs.readFile(path.join(fresh, "auth.json"), "utf8"), "{\"t\":1}");

  await v.changePassword("newpassword");
  await assert.rejects(Vault.open(d, "password1"), WrongPasswordError);
  const v2 = await Vault.open(d, "newpassword");
  const fresh2 = await tmp();
  assert.equal(await v2.loadProfileHome(p.id, fresh2), true);

  await v2.deleteProfile(p.id);
  await assert.rejects(fs.access(path.join(d, "profiles", `${p.id}.enc`)));
  assert.equal(v2.profiles().length, 0);
  const q = v2.addProfile({ tool: "codex", name: "z", kind: "apikey" });
  assert.equal(await v2.loadProfileHome(q.id, await tmp()), false);
});

test("devices persist", async () => {
  const d = await tmp();
  const v = await Vault.create(d, "password1");
  const a = v.upsertDevice("abc", { name: "Lab", hostname: "h", os: "linux", arch: "x64" });
  const first = a.firstSeen;
  await new Promise((r) => setTimeout(r, 5));
  const b = v.upsertDevice("abc", { hostname: "h", os: "linux", arch: "x64" });
  assert.equal(b.firstSeen, first);
  assert.equal(b.name, "Lab");
  assert.notEqual(b.lastSeen, first);
  v.setLastProfile("abc", "claude", "p1");
  v.setLastProfile("abc", "teamLead", "codex");
  await v.save();
  const v2 = await Vault.open(d, "password1");
  assert.deepEqual(v2.device("abc").lastProfile, { claude: "p1", teamLead: "codex" });
  v2.renameDevice("abc", "Home");
  assert.equal(v2.devices()[0].name, "Home");
  v2.forgetDevice("abc");
  assert.equal(v2.device("abc"), undefined);
});
