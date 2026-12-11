import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Vault, setKdfCostForTests } from "../lib/vault.mjs";
import { openSession } from "../lib/session.mjs";
import { addLogin } from "../lib/logins.mjs";

setKdfCostForTests(2 ** 10);
const tmp = () => fs.mkdtemp(path.join(os.tmpdir(), "bags-login-"));

function fakeUI(answers) {
  const q = [...answers];
  const next = async () => (q.length ? q.shift() : null);
  return {
    log: [],
    print(s) { this.log.push(s); },
    ask: next,
    askHidden: next,
    confirm: async () => true,
    async choose(_t, items) {
      const a = await next();
      if (a === null) return null;
      return items[Number(a) - 1]?.value ?? null;
    },
  };
}

async function deps(runInteractive) {
  const cache = await tmp();
  return {
    runInteractive,
    openSession: (v, p) => openSession(v, p, { cache }),
    ensureBinary: async (tool) => `/fake/${tool}`,
  };
}

test("claude api key login", async () => {
  const v = await Vault.create(await tmp(), "password1");
  const ui = fakeUI(["work", "2", "abc", "sk-ant-api03-x"]);
  const p = await addLogin(v, "claude", { ui, ...(await deps(async () => 0)) });
  assert.equal(p.kind, "apikey");
  assert.equal(p.secret, "sk-ant-api03-x");
  assert.equal(p.name, "work");
  assert.ok(ui.log.some((l) => /sk-ant-/.test(l)), "rejection message shown");
  assert.equal((await Vault.open(v.dir, "password1")).profiles("claude").length, 1);
});

test("claude subscription via setup-token", async () => {
  const v = await Vault.create(await tmp(), "password1");
  const calls = [];
  const ui = fakeUI(["pro", "1", "sk-ant-oat01-tok"]);
  const p = await addLogin(v, "claude", { ui, ...(await deps(async (cmd, args, o) => { calls.push([cmd, args, o.env.CLAUDE_CONFIG_DIR]); return 0; })) });
  assert.deepEqual(calls[0].slice(0, 2), ["/fake/claude", ["setup-token"]]);
  assert.ok(calls[0][2]);
  assert.equal(p.kind, "subscription");
  assert.equal(p.secret, "sk-ant-oat01-tok");
});

test("codex subscription without auth.json fails cleanly", async () => {
  const v = await Vault.create(await tmp(), "password1");
  const ui = fakeUI(["chatgpt", "1"]);
  const p = await addLogin(v, "codex", { ui, ...(await deps(async () => 0)) });
  assert.equal(p, null);
  assert.equal(v.profiles().length, 0);
});

test("codex subscription success saves auth.json", async () => {
  const v = await Vault.create(await tmp(), "password1");
  const ui = fakeUI(["chatgpt", "1"]);
  const p = await addLogin(v, "codex", {
    ui,
    ...(await deps(async (_c, args, o) => {
      assert.deepEqual(args, ["login"]);
      await fs.writeFile(path.join(o.env.CODEX_HOME, "auth.json"), "{}");
      return 0;
    })),
  });
  assert.equal(p.kind, "subscription");
  const fresh = await tmp();
  assert.equal(await v.loadProfileHome(p.id, fresh), true);
  await fs.access(path.join(fresh, "auth.json"));
});

test("codex api key passes key on stdin", async () => {
  const v = await Vault.create(await tmp(), "password1");
  const ui = fakeUI(["api", "2", "sk-proj-123"]);
  let seen;
  const p = await addLogin(v, "codex", {
    ui,
    ...(await deps(async (_c, args, o) => {
      seen = [args, o.stdinText];
      await fs.writeFile(path.join(o.env.CODEX_HOME, "auth.json"), "{}");
      return 0;
    })),
  });
  assert.deepEqual(seen, [["login", "--with-api-key"], "sk-proj-123"]);
  assert.equal(p.kind, "apikey");
  assert.equal(p.secret, undefined, "codex key lives in auth.json, not the index");
});

test("duplicate name re-asks", async () => {
  const v = await Vault.create(await tmp(), "password1");
  v.addProfile({ tool: "claude", name: "work", kind: "apikey", secret: "sk-ant-1" });
  const ui = fakeUI(["work", "home", "2", "sk-ant-2"]);
  const p = await addLogin(v, "claude", { ui, ...(await deps(async () => 0)) });
  assert.equal(p.name, "home");
});
