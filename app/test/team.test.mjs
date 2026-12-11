import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { parseVerdict, parseSplit, parseAssignments, runTeam, captureBaseline, describeChanges } from "../lib/team.mjs";

const tmp = () => fs.mkdtemp(path.join(os.tmpdir(), "bags-team-"));
const NOW = new Date(2026, 11, 11, 9, 5, 7);
const ui = { print() {} };
const W = (...ids) => ids.map((id) => ({ id, tool: id.split("-")[0], label: id }));
const split = (...pairs) => JSON.stringify({ summary: "s", parts: pairs.map(([owner, task]) => ({ owner, task, files: [`${task}.js`] })) });

// Fake agents keyed by worker id. `script[id]` may be a function (phase, prompt) → {text, code} | Promise.
function agents(script = {}) {
  const calls = [];
  const fn = async (id, phase, prompt) => {
    calls.push({ id, phase, prompt });
    const s = script[id];
    if (typeof s === "function") { const r = await s(phase, prompt); if (r) return r; }
    if (phase === "split") return { text: script.split ?? split(), code: 0 };
    if (phase === "review") return { text: script.review ?? "APPROVED", code: 0 };
    return { text: `${id} did ${phase}`, code: 0 };
  };
  fn.calls = calls;
  fn.of = (phase) => calls.filter((c) => c.phase === phase);
  return fn;
}
const LIMIT = { text: "Error: You've hit your usage limit. Try again later.", code: 1 };

test("parseVerdict", () => {
  assert.equal(parseVerdict("**APPROVED**").verdict, "APPROVED");
  const u = parseVerdict("Looks good");
  assert.deepEqual([u.verdict, u.clear], ["CHANGES_REQUESTED", false]);
});

test("parseSplit normalises owners to worker ids", () => {
  const ids = ["claude-bags", "claude-work", "codex-adams"];
  const s = parseSplit("```json\n" + split(["Claude-Bags", "api"], ["codex-adams", "ui"]) + "\n```", ids, "claude-bags");
  assert.deepEqual(s.parts.map((p) => p.owner), ["claude-bags", "codex-adams"]);
  const unknown = parseSplit(split(["gemini", "x"], ["claude-bags", "y"]), ids, "claude-bags");
  assert.deepEqual(unknown.parts.map((p) => p.owner).sort(), ["claude-bags", "claude-work"]);
  const dup = parseSplit(split(["codex-adams", "a"], ["codex-adams", "b"]), ids, "claude-bags");
  assert.equal(dup.parts.length, 1);
  assert.match(dup.parts[0].task, /a[\s\S]*b/);
  const many = parseSplit(split(["claude-bags", "1"], ["claude-work", "2"], ["codex-adams", "3"], ["x", "4"], ["y", "5"]), ids, "claude-bags");
  assert.equal(many.parts.length, 3);
  assert.equal(new Set(many.parts.map((p) => p.owner)).size, 3);
  assert.equal(parseSplit("nope", ids, "claude-bags"), null);
});

test("parseAssignments by worker id", () => {
  const a = parseAssignments("CHANGES_REQUESTED\nclaude-work: fix api\n- codex-adams: fix ui\ntidy", ["claude-bags", "claude-work", "codex-adams"], "claude-bags");
  assert.match(a["claude-work"], /fix api/);
  assert.match(a["codex-adams"], /fix ui/);
  assert.match(a["claude-bags"], /tidy/);
});

test("all parts start at the same time (3 workers)", async () => {
  const workers = W("claude-bags", "claude-work", "codex-adams");
  let started = 0, release;
  const all = new Promise((r) => { release = r; });
  const barrier = async (phase) => {
    if (phase !== "build") return null;
    if (++started === 3) release();
    await Promise.race([all, new Promise((_, rej) => setTimeout(() => rej(new Error("not parallel")), 2000))]);
    return null;
  };
  const runAgent = agents({
    split: split(["claude-bags", "a"], ["claude-work", "b"], ["codex-adams", "c"]),
    "claude-bags": barrier, "claude-work": barrier, "codex-adams": barrier,
  });
  const r = await runTeam({ task: "t", workers, leadId: "claude-bags", runAgent, ui, workdir: await tmp(), now: NOW });
  assert.equal(r.verdict, "APPROVED");
  assert.deepEqual(runAgent.of("build").map((c) => c.id).sort(), ["claude-bags", "claude-work", "codex-adams"]);
  assert.equal(runAgent.of("review")[0].id, "claude-bags");
  for (const f of ["split.json", "build-claude-bags.log", "build-codex-adams.log", "review.md", "summary.md"]) await fs.access(path.join(r.transcriptDir, f));
});

test("limited part is handed to a free login of the same tool", async () => {
  const workers = W("claude-bags", "codex-adams", "codex-b");
  const runAgent = agents({
    split: split(["claude-bags", "a"], ["codex-adams", "ui"], ["codex-b", "c"]),
    "codex-adams": (phase) => (phase === "build" ? LIMIT : null),
  });
  const r = await runTeam({ task: "t", workers, leadId: "claude-bags", runAgent, ui, workdir: await tmp(), now: NOW });
  const ui2 = r.parts.find((p) => p.task.startsWith("ui"));
  assert.deepEqual(ui2.history, ["codex-adams", "codex-b"]);
  assert.equal(ui2.status, "done");
  assert.deepEqual(r.exhausted, ["codex-adams"]);
  const handover = runAgent.of("build").find((c) => c.id === "codex-b" && /continue from the current state/i.test(c.prompt));
  assert.ok(handover, "handover prompt sent to codex-b");
  assert.equal(r.verdict, "APPROVED");
});

test("handover crosses tools when no same-tool login is left", async () => {
  const workers = W("claude-bags", "codex-adams");
  const runAgent = agents({ split: split(["claude-bags", "a"], ["codex-adams", "ui"]), "codex-adams": (p) => (p === "build" ? LIMIT : null) });
  const r = await runTeam({ task: "t", workers, leadId: "claude-bags", runAgent, ui, workdir: await tmp(), now: NOW });
  assert.deepEqual(r.parts.find((p) => p.task.startsWith("ui")).history, ["codex-adams", "claude-bags"]);
});

test("every account limited → INCOMPLETE, no review", async () => {
  const workers = W("claude-bags", "codex-adams");
  const lim = (p) => (p === "build" ? LIMIT : null);
  const runAgent = agents({ split: split(["claude-bags", "a"], ["codex-adams", "b"]), "claude-bags": lim, "codex-adams": lim });
  const r = await runTeam({ task: "t", workers, leadId: "claude-bags", runAgent, ui, workdir: await tmp(), now: NOW });
  assert.equal(r.verdict, "INCOMPLETE");
  assert.equal(runAgent.of("review").length, 0);
  assert.deepEqual(r.parts.map((p) => p.status), ["unfinished", "unfinished"]);
  assert.deepEqual(r.exhausted.sort(), ["claude-bags", "codex-adams"]);
  assert.match(await fs.readFile(path.join(r.transcriptDir, "summary.md"), "utf8"), /all accounts hit their limits/i);
});

test("lead limited at split → another login splits and reviews", async () => {
  const workers = W("claude-bags", "claude-work", "codex-adams");
  const runAgent = agents({
    "claude-bags": (p) => (p === "split" ? LIMIT : null),
    split: split(["claude-work", "a"], ["codex-adams", "b"]),
  });
  const r = await runTeam({ task: "t", workers, leadId: "claude-bags", runAgent, ui, workdir: await tmp(), now: NOW });
  assert.deepEqual(runAgent.of("split").map((c) => c.id), ["claude-bags", "claude-work"]);
  assert.equal(runAgent.of("review")[0].id, "claude-work");
  assert.ok(!runAgent.of("build").some((c) => c.id === "claude-bags"));
  assert.equal(r.verdict, "APPROVED");
});

test("one login → lead does everything", async () => {
  const runAgent = agents({ split: "can't split" });
  const r = await runTeam({ task: "t", workers: W("codex-adams"), leadId: "codex-adams", runAgent, ui, workdir: await tmp(), now: NOW });
  assert.deepEqual(runAgent.calls.map((c) => `${c.id}:${c.phase}`), ["codex-adams:split", "codex-adams:build", "codex-adams:review"]);
  assert.equal(r.verdict, "APPROVED");
});

test("fix round routed by worker id, in parallel, no re-review", async () => {
  const workers = W("claude-bags", "claude-work", "codex-adams");
  const runAgent = agents({ split: split(["claude-bags", "a"], ["claude-work", "b"], ["codex-adams", "c"]), review: "CHANGES_REQUESTED\nclaude-work: fix b\ncodex-adams: fix c" });
  const r = await runTeam({ task: "t", workers, leadId: "claude-bags", runAgent, ui, workdir: await tmp(), now: NOW });
  assert.deepEqual(runAgent.of("fix").map((c) => c.id).sort(), ["claude-work", "codex-adams"]);
  assert.match(runAgent.of("fix").find((c) => c.id === "codex-adams").prompt, /fix c/);
  assert.equal(runAgent.of("review").length, 1);
  assert.equal(r.verdict, "FIXED");
  await fs.access(path.join(r.transcriptDir, "fix-codex-adams.log"));
});

test("unclear review → lead fixes, summary says unclear", async () => {
  const runAgent = agents({ review: "meh" });
  const r = await runTeam({ task: "t", workers: W("claude-bags", "codex-adams"), leadId: "claude-bags", runAgent, ui, workdir: await tmp(), now: NOW });
  assert.deepEqual(runAgent.of("fix").map((c) => c.id), ["claude-bags"]);
  assert.equal(r.verdictClear, false);
  assert.match(await fs.readFile(path.join(r.transcriptDir, "summary.md"), "utf8"), /unclear/i);
});

test("a crashing builder (not a limit) marks the part failed and others continue", async () => {
  const runAgent = agents({ split: split(["claude-bags", "a"], ["codex-adams", "b"]), "codex-adams": (p) => (p === "build" ? { text: "segfault", code: 139 } : null) });
  const r = await runTeam({ task: "t", workers: W("claude-bags", "codex-adams"), leadId: "claude-bags", runAgent, ui, workdir: await tmp(), now: NOW });
  assert.deepEqual(r.parts.map((p) => p.status).sort(), ["done", "failed"]);
  assert.match(runAgent.of("review")[0].prompt, /segfault/);
});

test("review sees file changes; workers list given to the lead", async () => {
  const workdir = await tmp();
  const runAgent = agents({ "claude-bags": async (p) => { if (p === "build") await fs.writeFile(path.join(workdir, "new.txt"), "hello"); return null; } });
  await runTeam({ task: "t", workers: W("claude-bags", "codex-adams"), leadId: "claude-bags", runAgent, ui, workdir, now: NOW });
  assert.match(runAgent.of("split")[0].prompt, /claude-bags \(Claude\), codex-adams \(Codex\)/);
  assert.match(runAgent.of("review")[0].prompt, /added: new\.txt/);
});

test("describeChanges caps size", async () => {
  const workdir = await tmp();
  const base = await captureBaseline(workdir);
  await fs.writeFile(path.join(workdir, "big.txt"), "a".repeat(300 * 1024));
  const d = await describeChanges(workdir, base);
  assert.ok(d.text.length <= 205 * 1024);
});

// ---------- split-screen hooks ----------

test("onStatus reports working/done, limits and take-overs", async () => {
  const events = [];
  const workers = W("claude-bags", "codex-adams", "codex-b");
  const runAgent = agents({ split: split(["claude-bags", "a"], ["codex-adams", "ui"], ["codex-b", "c"]), "codex-adams": (p) => (p === "build" ? LIMIT : null) });
  await runTeam({ task: "t", workers, leadId: "claude-bags", runAgent, ui, workdir: await tmp(), now: NOW, onStatus: (id, status, phase) => events.push(`${id}|${status}|${phase}`) });
  assert.ok(events.includes("claude-bags|working|split"));
  assert.ok(events.includes("claude-bags|done ✔|build"));
  assert.ok(events.includes("codex-adams|hit limit ✖|build"));
  assert.ok(events.some((e) => /^codex-b\|working\|build \(took over\)$/.test(e)), events.join("\n"));
});

test("a note after a build runs a note step for that login before the review", async () => {
  const notes = { "codex-adams": ["use tailwind"] };
  const runAgent = agents({ split: split(["claude-bags", "a"], ["codex-adams", "ui"]) });
  await runTeam({ task: "t", workers: W("claude-bags", "codex-adams"), leadId: "claude-bags", runAgent, ui, workdir: await tmp(), now: NOW, takeNote: (id) => (notes[id]?.length ? notes[id].shift() : null) });
  const order = runAgent.calls.map((c) => `${c.id}:${c.phase}`);
  const ni = order.indexOf("codex-adams:note");
  assert.ok(ni > order.indexOf("codex-adams:build") && ni < order.indexOf("claude-bags:review"), order.join(" "));
  assert.match(runAgent.of("note")[0].prompt, /use tailwind/);
});

test("a note for an idle login is delivered before the review", async () => {
  const notes = {};
  const runAgent = agents({
    split: split(["claude-bags", "a"]),
    "claude-bags": (p) => { if (p === "build") notes["codex-adams"] = ["also write docs"]; return null; },
  });
  await runTeam({ task: "t", workers: W("claude-bags", "codex-adams"), leadId: "claude-bags", runAgent, ui, workdir: await tmp(), now: NOW, takeNote: (id) => (notes[id]?.length ? notes[id].shift() : null) });
  const order = runAgent.calls.map((c) => `${c.id}:${c.phase}`);
  assert.ok(order.indexOf("codex-adams:note") >= 0 && order.indexOf("codex-adams:note") < order.indexOf("claude-bags:review"), order.join(" "));
});

test("a note for a login that hit its limit goes to whoever took its part", async () => {
  const notes = { "codex-adams": ["make it blue"] };
  const workers = W("claude-bags", "codex-adams", "codex-b");
  let taken = false;
  const runAgent = agents({ split: split(["claude-bags", "a"], ["codex-adams", "ui"]), "codex-adams": (p) => (p === "build" ? LIMIT : null) });
  await runTeam({ task: "t", workers, leadId: "claude-bags", runAgent, ui, workdir: await tmp(), now: NOW,
    takeNote: (id) => { if (id === "codex-adams" && !taken) { taken = true; return notes[id].shift(); } return null; } });
  const note = runAgent.of("note")[0];
  assert.equal(note.id, "codex-b");
  assert.match(note.prompt, /make it blue/);
});

test("stop: no new parts start, no review, verdict STOPPED", async () => {
  let stop = false;
  const runAgent = agents({ split: split(["claude-bags", "a"], ["codex-adams", "b"]), "claude-bags": (p) => { if (p === "build") stop = true; return null; } });
  const r = await runTeam({ task: "t", workers: W("claude-bags", "codex-adams"), leadId: "claude-bags", runAgent, ui, workdir: await tmp(), now: NOW, shouldStop: () => stop });
  assert.equal(r.verdict, "STOPPED");
  assert.equal(runAgent.of("review").length, 0);
  assert.ok(typeof r.summary === "string" && r.summary.includes("STOPPED"));
});

// ---------- split-screen review fixes ----------

test("R1: a login never runs two note jobs at once", async () => {
  const busy = new Map(); let overlap = false;
  const notes = { "claude-bags": ["n0"], "claude-a": ["n1"], "claude-b": ["n2"] };
  const runAgent = async (id, phase) => {
    if (phase === "split") return { text: split(["claude-bags", "x"], ["claude-a", "y"], ["claude-b", "z"]), code: 0 };
    if (phase === "review") return { text: "APPROVED", code: 0 };
    if (phase === "build" && id !== "claude-bags") return LIMIT;
    if (busy.get(id)) overlap = true;
    busy.set(id, true);
    await new Promise((r) => setTimeout(r, 20));
    busy.set(id, false);
    return { text: "ok", code: 0 };
  };
  let lead_done = false;
  await runTeam({ task: "t", workers: W("claude-bags", "claude-a", "claude-b"), leadId: "claude-bags", runAgent, ui, workdir: await tmp(), now: NOW,
    takeNote: (id) => { if (id === "claude-bags" && !lead_done) { lead_done = true; return null; } return notes[id]?.length ? notes[id].shift() : null; } });
  assert.equal(overlap, false);
});

test("R2: the final check sees edits and reports from notes", async () => {
  const workdir = await tmp();
  const notes = { "codex-adams": ["add footer"] };
  let reviewPrompt = "";
  let afterBuild = false;
  const runAgent = async (id, phase, prompt) => {
    if (phase === "split") return { text: split(["claude-bags", "a"]), code: 0 };
    if (phase === "build") { afterBuild = true; return { text: "built", code: 0 }; }
    if (phase === "note") { await fs.writeFile(path.join(workdir, "footer.html"), "<footer/>"); return { text: "added the footer", code: 0 }; }
    reviewPrompt = prompt;
    return { text: "APPROVED", code: 0 };
  };
  await runTeam({ task: "t", workers: W("claude-bags", "codex-adams"), leadId: "claude-bags", runAgent, ui, workdir, now: NOW,
    takeNote: (id) => (afterBuild && notes[id]?.length ? notes[id].shift() : null) });
  assert.match(reviewPrompt, /added: footer\.html/);
  assert.match(reviewPrompt, /added the footer/);
});

test("R3: after q, a killed run is never retried or handed to another login", async () => {
  let stop = false;
  const calls = [];
  const runAgent = async (id, phase) => {
    calls.push(`${id}:${phase}`);
    if (phase === "split") { stop = true; return { text: "API Error: Overloaded", code: 1 }; }
    return { text: "ok", code: 0 };
  };
  const r = await runTeam({ task: "t", workers: W("claude-bags", "claude-a"), leadId: "claude-bags", runAgent, ui, workdir: await tmp(), now: NOW, retryDelayMs: 1, shouldStop: () => stop });
  assert.deepEqual(calls, ["claude-bags:split"]);
  assert.deepEqual(r.exhausted, []);
  assert.equal(r.verdict, "STOPPED");
});

test("R5: notes that could not be delivered are listed, not lost", async () => {
  const notes = { "claude-a": ["make it blue"] };
  const both = (p) => (p === "build" ? LIMIT : null);
  const runAgent = agents({ split: split(["claude-bags", "x"], ["claude-a", "y"]), "claude-bags": both, "claude-a": both });
  const r = await runTeam({ task: "t", workers: W("claude-bags", "claude-a"), leadId: "claude-bags", runAgent, ui, workdir: await tmp(), now: NOW,
    takeNote: (id) => (notes[id]?.length ? notes[id].shift() : null) });
  assert.match(r.summary, /not delivered[\s\S]*make it blue/i);
});
