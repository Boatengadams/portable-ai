// Tests for the final-review findings on multi-account Team / solo switching.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { classifyFailure } from "../lib/workers.mjs";
import { runTeam, headlessRunner } from "../lib/team.mjs";
import { exportConversation, importConversation } from "../lib/carry.mjs";
import { trackChild, trackedChildren } from "../lib/session.mjs";

const tmp = () => fs.mkdtemp(path.join(os.tmpdir(), "bags-mf-"));
const W = (...ids) => ids.map((id) => ({ id, tool: id.split("-")[0], label: id }));
const ui = { print() {} };
const split = (...pairs) => JSON.stringify({ summary: "s", parts: pairs.map(([owner, task]) => ({ owner, task, files: [`${task}.js`] })) });

test("#1 classifyFailure: account limits vs transient vs ordinary errors", () => {
  assert.equal(classifyFailure({ text: "done", code: 0 }), "ok");
  assert.equal(classifyFailure({ text: "Error: You've hit your usage limit", code: 1 }), "limit");
  assert.equal(classifyFailure({ text: "insufficient_quota", code: 1 }), "limit");
  assert.equal(classifyFailure({ text: "API Error: 529 Overloaded", code: 1 }), "transient");
  assert.equal(classifyFailure({ text: "HTTP 429 Too Many Requests", code: 1 }), "transient");
  assert.equal(classifyFailure({ text: "TypeError at app.js:429", code: 1 }), "error");
  assert.equal(classifyFailure({ text: "test 'rate limiter returns 429' failed: quota helper", code: 1 }), "error");
  // Only the tail counts: a transcript mentioning limits early on doesn't make the failure a limit.
  const long = "grep hit: usage limit docs\n" + "x".repeat(10000) + "\nfatal: compile error";
  assert.equal(classifyFailure({ text: long, code: 1, tail: "fatal: compile error" }), "error");
});

test("#1 a task about 429s with one ordinary failure does not exhaust everyone", async () => {
  const calls = [];
  const runAgent = async (id, phase) => {
    calls.push(`${id}:${phase}`);
    if (phase === "split") return { text: split(["claude-a", "limiter"], ["claude-b", "tests"]), code: 0 };
    if (phase === "review") return { text: "APPROVED", code: 0 };
    if (id === "claude-b") return { text: "tests failed: expected 429 got 200", code: 1 };
    return { text: "ok", code: 0 };
  };
  const r = await runTeam({ task: "add rate limiter returning 429", workers: W("claude-a", "claude-b", "claude-c"), leadId: "claude-a", runAgent, ui, workdir: await tmp() });
  assert.deepEqual(r.exhausted, []);
  assert.equal(r.parts.find((p) => p.task === "tests").status, "failed");
});

test("#1 transient overload: same login retried once, then failed (not exhausted)", async () => {
  let n = 0;
  const runAgent = async (id, phase) => {
    if (phase === "split") return { text: split(["claude-a", "x"]), code: 0 };
    if (phase === "review") return { text: "APPROVED", code: 0 };
    n++;
    return { text: "API Error: 529 overloaded_error", code: 1 };
  };
  const r = await runTeam({ task: "t", workers: W("claude-a"), leadId: "claude-a", runAgent, ui, workdir: await tmp(), retryDelayMs: 1 });
  assert.equal(n, 2);
  assert.deepEqual(r.exhausted, []);
  assert.equal(r.parts[0].status, "failed");
});

test("#2 nothing works → FAILED, never FIXED; failed review skips fixes", async () => {
  const fixes = [];
  const runAgent = async (id, phase) => {
    if (phase === "fix") fixes.push(id);
    return { text: "Could not start: ENOENT", code: 1 };
  };
  const r = await runTeam({ task: "t", workers: W("claude-a", "codex-b"), leadId: "claude-a", runAgent, ui, workdir: await tmp() });
  assert.equal(r.verdict, "FAILED");
  assert.deepEqual(fixes, []);
});

test("#2 FIXED only when every fix part succeeds; huge reports are capped", async () => {
  let reviewPrompt = "";
  const runAgent = async (id, phase, prompt) => {
    if (phase === "split") return { text: split(["claude-a", "a"], ["codex-b", "b"]), code: 0 };
    if (phase === "build") return { text: "y".repeat(100000), code: 0 };
    if (phase === "review") { reviewPrompt = prompt; return { text: "CHANGES_REQUESTED\ncodex-b: fix b", code: 0 }; }
    return { text: "fix crashed", code: 1 };
  };
  const r = await runTeam({ task: "t", workers: W("claude-a", "codex-b"), leadId: "claude-a", runAgent, ui, workdir: await tmp() });
  assert.notEqual(r.verdict, "FIXED");
  assert.ok(reviewPrompt.length < 40000, `review prompt ${reviewPrompt.length} chars`);
});

test("#3 a transcript write error doesn't crash the launcher", async () => {
  const workdir = await tmp();
  const unhandled = [];
  const onUnhandled = (e) => unhandled.push(e);
  process.on("unhandledRejection", onUnhandled);
  const runAgent = async (id, phase) => {
    if (phase === "split") return { text: split(["claude-a", "a"]), code: 0 };
    if (phase === "build") {
      const dir = (await fs.readdir(path.join(workdir, ".bags-team")))[0];
      await fs.chmod(path.join(workdir, ".bags-team", dir), 0o500);
    }
    return { text: phase === "review" ? "APPROVED" : "ok", code: 0 };
  };
  try {
    await runTeam({ task: "t", workers: W("claude-a"), leadId: "claude-a", runAgent, ui, workdir }).catch(() => {});
    await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual(unhandled, []);
  } finally {
    process.off("unhandledRejection", onUnhandled);
    const dir = (await fs.readdir(path.join(workdir, ".bags-team")))[0];
    await fs.chmod(path.join(workdir, ".bags-team", dir), 0o700);
  }
});

test("#5 team child processes are tracked for Ctrl+C cleanup", { skip: process.platform === "win32" }, async () => {
  const dir = await tmp();
  const bin = path.join(dir, "fake");
  await fs.writeFile(bin, "#!/bin/sh\ncat >/dev/null; sleep 0.3; echo ok\n", { mode: 0o755 });
  const w = [{ id: "claude-a", tool: "claude", label: "a", color: 1, bin, session: { dir, env: () => ({ ...process.env }) } }];
  const run = headlessRunner(w, dir);
  const p = run("claude-a", "build", "go");
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(trackedChildren().length, 1);
  await p;
  assert.equal(trackedChildren().length, 0);
  assert.equal(typeof trackChild, "function");
});

test("#7 carried conversation keeps its modification times", async () => {
  const from = await tmp(), to = await tmp();
  const d = path.join(from, "projects", "-w");
  await fs.mkdir(d, { recursive: true });
  await fs.writeFile(path.join(d, "old.jsonl"), "{}");
  await fs.writeFile(path.join(d, "new.jsonl"), "{}");
  const t = Date.now() / 1000;
  await fs.utimes(path.join(d, "old.jsonl"), t - 1000, t - 1000);
  await fs.utimes(path.join(d, "new.jsonl"), t - 10, t - 10);
  await importConversation(to, await exportConversation("claude", from, "/w"));
  const m = async (f) => (await fs.stat(path.join(to, "projects", "-w", f))).mtimeMs;
  assert.ok((await m("new.jsonl")) > (await m("old.jsonl")));
  assert.ok(Math.abs((await m("new.jsonl")) - (t - 10) * 1000) < 2000);
});

test("UTF-8 split across chunks stays intact", { skip: process.platform === "win32" }, async () => {
  const dir = await tmp();
  const bin = path.join(dir, "fake");
  // prints "ɛkɔm" with the multi-byte char split across two writes
  await fs.writeFile(bin, "#!/bin/sh\ncat >/dev/null; printf '\\311'; sleep 0.1; printf '\\233k\\311\\224m'\n", { mode: 0o755 });
  const w = [{ id: "claude-a", tool: "claude", label: "a", color: 1, bin, session: { dir, env: () => ({ ...process.env }) } }];
  const r = await headlessRunner(w, dir)("claude-a", "build", "go");
  assert.equal(r.text, "ɛkɔm");
});

test("#4 one session failing to open still closes the others", async () => {
  const { runTeamMenu } = await import("../lib/team.mjs");
  const profiles = [
    { id: "p1", tool: "claude", name: "A", kind: "apikey", secret: "s" },
    { id: "p2", tool: "codex", name: "B", kind: "apikey" },
    { id: "p3", tool: "codex", name: "C", kind: "apikey" },
  ];
  const vault = { profiles: (t) => profiles.filter((p) => !t || p.tool === t), setLastProfile() {}, save: async () => {} };
  const closed = [];
  const deps = {
    ensureBinary: async (t) => `/bin/${t}`,
    openSession: async (_v, p) => {
      if (p.id === "p2") { await new Promise((r) => setTimeout(r, 5)); throw new Error("disk full"); }
      await new Promise((r) => setTimeout(r, 30)); // finishes AFTER the failure
      return { dir: "/x", env: () => ({}), close: async () => { closed.push(p.id); } };
    },
  };
  const answers = ["a", "", "1", "do it", "."];
  const ui = {
    print() {},
    ask: async () => answers.shift() ?? null,
    choose: async (_t, items) => items[Number(answers.shift()) - 1]?.value ?? null,
    chooseMany: async (_t, items) => { answers.shift(); answers.shift(); return items.map((i) => i.value); },
  };
  await assert.rejects(runTeamMenu(vault, { id: "d", lastProfile: {} }, ui, deps), /disk full/);
  assert.deepEqual(closed.sort(), ["p1", "p3"]);
});
