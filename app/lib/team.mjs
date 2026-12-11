// Team mode with many logins: the lead splits the task into ≤1 part per login → every part is built AT THE SAME
// TIME by its login → a login that hits its usage limit hands its part to another free login → the lead (or a
// stand-in) checks, fixes small things and approves → at most `fixRounds` parallel fix rounds. Everything auto-approved.
import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { headlessCommand } from "./agents.mjs";
import { toolEnv } from "./runtime.mjs";
import { classifyFailure, makeWorkers, tagFor } from "./workers.mjs";
import { trackChild, stopTrackedChildren, addStopHook } from "./session.mjs";
import { Dashboard } from "./dashboard.mjs";

const execFileP = promisify(execFile);
const TOOL = { claude: "Claude", codex: "Codex" };
const SKIP = new Set([".git", "node_modules", ".bags-team"]);
const CAP = 200 * 1024;
const REPORT_CAP = 8 * 1024;
const capReport = (t) => { t = String(t || ""); return t.length > REPORT_CAP ? `…(earlier output trimmed)\n${t.slice(-REPORT_CAP)}` : t; };
const HANDOVER = "\nNOTE: Another agent started this part and stopped early (it hit its usage limit); continue from the current state of the files.";

const workersList = (workers) => workers.map((w) => `${w.id} (${TOOL[w.tool]})`).join(", ");

export const SPLIT_PROMPT = (task, workers, leadId) => [
  `You are the LEAD (${leadId}) of a team of AI agents that will work AT THE SAME TIME in this folder.`,
  `Available agents (use these exact ids as owners): ${workersList(workers)}.`,
  "Quickly split the task into independent parts — at most one per agent, fewer if the task is small — that touch DIFFERENT files so no two agents ever edit the same file. You may give yourself a part.",
  "Do not do the work and do not modify anything now — be fast.",
  'Reply with ONLY this JSON: {"summary":"<one line>","parts":[{"owner":"<agent id>","task":"<instructions>","files":["<paths>"]}]}',
  "",
  `TASK:\n${task}`,
].join("\n");

export const BUILD_PROMPT = (task, part, others, handover) => [
  "You are one of several AI agents working AT THE SAME TIME in this folder. Work fast and finish your part.",
  "All your tool use is pre-approved. Do not ask questions. Only touch the files of YOUR PART; other agents are editing their own files right now.",
  "",
  `OVERALL TASK:\n${task}`,
  `\nYOUR PART:\n${part.task}${part.files?.length ? `\nYour files: ${part.files.join(", ")}` : ""}`,
  others.length ? `\nOTHER AGENTS' PARTS (don't do them, don't edit their files):\n${others.map((o) => `- ${o.task.split("\n")[0]}${o.files?.length ? ` [${o.files.join(", ")}]` : ""}`).join("\n")}` : "",
  handover ? HANDOVER : "",
  "\nWhen done, reply with a short summary of what you changed.",
].join("\n");

export const REVIEW_PROMPT = (task, split, reports, changes, workers) => [
  "You are the LEAD and you are in charge of approval. All agents have finished. Check the result against the task.",
  "Fix small problems YOURSELF right now (you have full permissions), then approve.",
  "The FIRST LINE of your answer must be exactly APPROVED or CHANGES_REQUESTED.",
  `Use CHANGES_REQUESTED only for bigger problems, followed by one line per fix starting with the agent id, e.g. \`${workers[0].id}: <fix>\`. Agents: ${workersList(workers)}.`,
  "",
  `TASK:\n${task}`,
  `\nHOW IT WAS SPLIT:\n${JSON.stringify(split, null, 2)}`,
  `\nAGENT REPORTS:\n${reports}`,
  `\nCHANGES MADE:\n${changes}`,
].join("\n");

export const FIX_PROMPT = (task, part, _others, handover) => [
  "You are one of several AI agents fixing review findings AT THE SAME TIME. All tool use is pre-approved; work fast, no questions.",
  `\nOVERALL TASK:\n${task}`,
  `\nFIX THESE (yours only):\n${part.task}`,
  handover ? HANDOVER : "",
  "\nReply with a short summary of what you fixed.",
].join("\n");

// First JSON object in the reply → {summary, parts:[{owner, task, files}]}; owners are worker ids, ≤1 part each.
export function parseSplit(text, workerIds, leadId) {
  const s = String(text);
  const a = s.indexOf("{"), b = s.lastIndexOf("}");
  if (a < 0 || b <= a) return null;
  let obj;
  try { obj = JSON.parse(s.slice(a, b + 1)); } catch { return null; }
  if (!obj || !Array.isArray(obj.parts) || !workerIds.length) return null;
  const ids = new Set(workerIds);
  const parts = [];
  const byOwner = new Map();
  const orphans = [];
  for (const p of obj.parts) {
    if (!p?.task) continue;
    const owner = String(p.owner || "").trim().toLowerCase();
    const part = { owner, task: String(p.task), files: Array.isArray(p.files) ? p.files.map(String) : [] };
    if (!ids.has(owner)) { orphans.push(part); continue; }
    const cur = byOwner.get(owner);
    if (cur) { cur.task += `\n${part.task}`; cur.files.push(...part.files); } else { byOwner.set(owner, part); parts.push(part); }
  }
  const fallback = ids.has(leadId) ? leadId : workerIds[0];
  for (const part of orphans) {
    const freeId = workerIds.find((id) => !byOwner.has(id));
    if (freeId) { part.owner = freeId; byOwner.set(freeId, part); parts.push(part); continue; }
    const into = byOwner.get(fallback) || parts[0];
    into.task += `\n${part.task}`;
    into.files.push(...part.files);
  }
  if (!parts.length) return null;
  return { summary: String(obj.summary || ""), parts };
}

// `<worker id>: fix` lines → {id: notes}; anything unassigned goes to the lead.
export function parseAssignments(text, workerIds, leadId) {
  const out = Object.fromEntries(workerIds.map((id) => [id, ""]));
  const all = String(text).split(/\r?\n/);
  const first = all.findIndex((l) => l.trim());
  for (const raw of all.slice(first + 1)) {
    const line = raw.replace(/^\s*[-*\d.)]+\s*/, "").trim();
    if (!line) continue;
    const m = /^([a-z0-9-]+)\s*:\s*(.+)$/i.exec(line);
    if (m && m[1].toLowerCase() in out) out[m[1].toLowerCase()] += `- ${m[2]}\n`;
    else out[leadId] = (out[leadId] || "") + `- ${line}\n`;
  }
  return out;
}

export function parseVerdict(text) {
  const first = (String(text).split(/\r?\n/).find((l) => l.trim()) || "").trim();
  const word = first.replace(/^[#>*\s`_-]+|[*`_\s.:!]+$/g, "").toUpperCase();
  if (word === "APPROVED") return { verdict: "APPROVED", clear: true, notes: text };
  if (word === "CHANGES_REQUESTED" || word === "CHANGES REQUESTED") return { verdict: "CHANGES_REQUESTED", clear: true, notes: text };
  return { verdict: "CHANGES_REQUESTED", clear: false, notes: text };
}

async function isGitRepo(dir) {
  try {
    const { stdout } = await execFileP("git", ["-C", dir, "rev-parse", "--is-inside-work-tree"]);
    return stdout.trim() === "true";
  } catch { return false; }
}

export async function snapshotDir(dir) {
  const map = new Map();
  async function walk(abs, rel) {
    let entries;
    try { entries = await fs.readdir(abs, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (SKIP.has(e.name)) continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      const a = path.join(abs, e.name);
      if (e.isDirectory()) await walk(a, r);
      else if (e.isFile()) {
        // size + mtime is enough to spot edits and stays fast in big folders
        const st = await fs.stat(a);
        map.set(r, `${st.size}:${st.mtimeMs}`);
      }
    }
  }
  await walk(dir, "");
  return map;
}

export function diffSnapshots(before, after) {
  const added = [], modified = [], deleted = [];
  for (const [k, h] of after) if (!before.has(k)) added.push(k); else if (before.get(k) !== h) modified.push(k);
  for (const k of before.keys()) if (!after.has(k)) deleted.push(k);
  return { added: added.sort(), modified: modified.sort(), deleted: deleted.sort() };
}

export async function captureBaseline(workdir) {
  const git = await isGitRepo(workdir);
  return { git, snap: git ? null : await snapshotDir(workdir) };
}

function cap(text) {
  return text.length > CAP ? `${text.slice(0, CAP)}\n…truncated (change set larger than 200 KB)` : text;
}

export async function describeChanges(workdir, baseline) {
  if (baseline.git) {
    const ex = ["--", ".", ":(exclude).bags-team"];
    const { stdout: status } = await execFileP("git", ["-C", workdir, "status", "--porcelain", "--untracked-files=all", ...ex], { maxBuffer: 64 << 20 });
    const { stdout: diff } = await execFileP("git", ["-C", workdir, "diff", "HEAD", ...ex], { maxBuffer: 64 << 20 }).catch(() => execFileP("git", ["-C", workdir, "diff", ...ex], { maxBuffer: 64 << 20 }));
    const files = status.split("\n").filter(Boolean).map((l) => l.slice(3));
    let text = `git status:\n${status || "(no changes)"}\n\ngit diff:\n${diff}`;
    for (const l of status.split("\n").filter((x) => x.startsWith("?? "))) {
      const f = l.slice(3);
      try { text += `\n\n--- new file ${f} ---\n${await fs.readFile(path.join(workdir, f), "utf8")}`; } catch { /* dir or unreadable */ }
    }
    return { text: cap(text), files };
  }
  const d = diffSnapshots(baseline.snap, await snapshotDir(workdir));
  const files = [...d.added, ...d.modified, ...d.deleted];
  let text = [...d.added.map((f) => `added: ${f}`), ...d.modified.map((f) => `modified: ${f}`), ...d.deleted.map((f) => `deleted: ${f}`)].join("\n") || "(no file changes)";
  for (const f of [...d.added, ...d.modified]) {
    text += `\n\n--- ${f} ---\n${await fs.readFile(path.join(workdir, ...f.split("/")), "utf8")}`;
    if (text.length > CAP) break;
  }
  return { text: cap(text), files };
}

function stamp(d) {
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

export const NOTE_PROMPT = (task, part, note) => [
  "The user has sent you an extra instruction while the team is working. All tool use is pre-approved; work fast, no questions.",
  `\nOVERALL TASK:\n${task}`,
  part ? `\nYOUR PART:\n${part.task}` : "",
  `\nTHE USER ADDS:\n${note}`,
  "\nApply it now, then reply with a short summary of what you changed.",
].join("\n");

// Hooks (all optional) used by the split screen:
//   onStatus(id, status, phase)  — live status per login
//   takeNote(id) → string|null   — a note the user typed for that login
//   shouldStop() → boolean       — the user pressed q: start nothing new, skip the review
export async function runTeam({ task, workers, leadId, runAgent, ui, workdir, fixRounds = 1, now = new Date(), retryDelayMs = 5000,
  onStatus = () => {}, takeNote = () => null, shouldStop = () => false }) {
  const transcriptDir = path.join(workdir, ".bags-team", stamp(now));
  await fs.mkdir(transcriptDir, { recursive: true });
  const t0 = Date.now();
  const secs = () => `${Math.round((Date.now() - t0) / 1000)}s`;
  const byId = new Map(workers.map((w) => [w.id, w]));
  const exhausted = new Set();
  const usable = () => workers.filter((w) => !exhausted.has(w.id));
  const call = async (id, phase, prompt) => {
    try { return await runAgent(id, phase, prompt); } catch (e) { return { text: `ERROR: ${e.message}`, code: 1 }; }
  };
  // Transcript writes must never crash a run (USB pulled, disk full, folder made read-only).
  const log = (name, text) => fs.appendFile(path.join(transcriptDir, name), `${text}\n`).catch(() => {});
  const save = (name, text) => fs.writeFile(path.join(transcriptDir, name), text).catch(() => {});
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  // Run once; on a transient error (server overloaded / short rate limit) retry the same login once.
  const STOPPED = { r: { text: "stopped by the user", code: 1 }, kind: "stopped" };
  const attempt = async (id, phase, prompt) => {
    if (shouldStop()) return STOPPED;
    let r = await call(id, phase, prompt);
    if (shouldStop()) return { r, kind: "stopped" }; // killed by q / Ctrl+C: never retry or hand over
    let kind = classifyFailure(r);
    if (kind === "transient") {
      ui.print(`  … ${byId.get(id).label}: server busy, retrying once`);
      await sleep(retryDelayMs);
      if (shouldStop()) return STOPPED;
      r = await call(id, phase, prompt);
      if (shouldStop()) return { r, kind: "stopped" };
      kind = classifyFailure(r);
      if (kind === "transient") kind = "error";
    }
    return { r, kind };
  };

  // Run a single job (split / review) on the preferred login, falling back to others if it is limited.
  async function runOn(preferredId, phase, prompt) {
    const tool = byId.get(preferredId)?.tool;
    const order = [preferredId, ...workers.filter((w) => w.tool === tool && w.id !== preferredId).map((w) => w.id), ...workers.filter((w) => w.tool !== tool).map((w) => w.id)];
    for (const id of order) {
      if (shouldStop()) return null;
      if (exhausted.has(id)) continue;
      onStatus(id, "working", phase);
      const { r, kind } = await attempt(id, phase, prompt);
      if (kind === "stopped") { onStatus(id, "stopped", phase); return null; }
      await log(`${phase}.log`, `--- ${id} (${kind}) ---\n${r.text}`);
      if (kind === "limit") { exhausted.add(id); onStatus(id, "hit limit ✖", phase); ui.print(`  ⚠ ${byId.get(id).label} hit its usage limit — handing ${phase} to another login`); continue; }
      onStatus(id, kind === "ok" ? "done ✔" : "failed ✖", phase);
      return { id, r };
    }
    return null;
  }

  // Run any notes the user typed for `noteId` on login `runId` (they differ when the noted login hit its limit).
  async function deliverNotes(noteId, runId, part) {
    let extra = "";
    for (let note = takeNote(noteId); note && !shouldStop(); note = takeNote(noteId)) {
      onStatus(runId, "working", "note");
      ui.print(`  ✎ ${byId.get(runId).label} is applying your note`);
      const { r, kind } = await attempt(runId, "note", NOTE_PROMPT(task, part, note));
      if (kind === "stopped") break;
      await log(`note-${runId}.log`, r.text);
      onStatus(runId, kind === "ok" ? "done ✔" : kind === "limit" ? "hit limit ✖" : "failed ✖", "note");
      if (kind === "limit") exhausted.add(runId);
      extra += `\n[note "${note.slice(0, 60)}" → ${kind}]\n${r.text}`;
      if (kind !== "ok") break;
    }
    return extra;
  }

  // Run parts in parallel; a limited login's part is requeued onto another login (same tool first).
  async function schedule(parts, phase, promptFor) {
    const queue = [...parts];
    const free = new Set(usable().map((w) => w.id));
    const running = new Set();
    const pick = (part) => {
      if (free.has(part.owner) && !exhausted.has(part.owner)) return part.owner;
      const same = usable().filter((w) => w.tool === part.tool);
      if (same.length) return same.find((w) => free.has(w.id))?.id; // wait for a same-tool login if one is busy
      return usable().find((w) => free.has(w.id))?.id;
    };
    const start = (part, id) => {
      free.delete(id);
      part.history.push(id);
      const job = (async () => {
        try {
          const tookOver = part.history.length > 1;
          onStatus(id, "working", tookOver ? `${phase} (took over)` : phase);
          const { r, kind } = await attempt(id, phase, promptFor(part, tookOver));
          await log(`${phase}-${id}.log`, r.text);
          if (kind === "stopped") { part.status = "unfinished"; onStatus(id, "stopped", phase); free.add(id); return; }
          if (kind === "limit") {
            exhausted.add(id);
            onStatus(id, "hit limit ✖", phase);
            ui.print(`  ⚠ ${byId.get(id).label} hit its usage limit — its part goes to another login [${secs()}]`);
            queue.push(part);
            return;
          }
          part.status = kind === "ok" ? "done" : "failed";
          part.report = r.text;
          onStatus(id, kind === "ok" ? "done ✔" : "failed ✖", phase);
          if (kind === "ok") part.report += await deliverNotes(id, id, part);
        } catch (e) {
          part.status = "failed";
          part.report = `ERROR: ${e.message}`;
        }
        free.add(id);
      })();
      running.add(job);
      job.then(() => running.delete(job), () => running.delete(job));
    };
    for (;;) {
      for (const part of [...queue]) {
        if (shouldStop()) break;
        const id = pick(part);
        if (!id) continue;
        queue.splice(queue.indexOf(part), 1);
        start(part, id);
      }
      if (!running.size) break;
      await Promise.race(running);
    }
    for (const part of queue) part.status = "unfinished";
  }

  // 1. Split
  ui.print(`\n▶ ${byId.get(leadId).label} (in charge) is splitting the task for ${workers.length} login(s)…`);
  const splitRun = await runOn(leadId, "split", SPLIT_PROMPT(task, workers, leadId));
  const lead = splitRun?.id || leadId;
  let split = splitRun ? parseSplit(splitRun.r.text, usable().map((w) => w.id), lead) : null;
  if (!split) split = { summary: "not split — the lead does the whole task", parts: [{ owner: lead, task, files: [] }] };
  await save("split.json", JSON.stringify(split, null, 2));
  const parts = split.parts.map((p) => ({ ...p, tool: byId.get(p.owner).tool, status: "queued", history: [] }));
  for (const p of parts) ui.print(`  • ${byId.get(p.owner).label}: ${p.task.split("\n")[0].slice(0, 110)}`);

  // 2. Build everything at the same time
  ui.print(`\n▶ Building in parallel (${parts.map((p) => byId.get(p.owner).label).join(" + ")})… [${secs()}]`);
  const baseline = await captureBaseline(workdir);
  if (splitRun) await schedule(parts, "build", (part, handover) => BUILD_PROMPT(task, part, parts.filter((o) => o !== part), handover));
  else for (const p of parts) p.status = "unfinished";
  // Notes still waiting (idle logins, or logins that hit their limit → whoever has their part now).
  // Delivered BEFORE the check so the reviewer sees them; one login never runs two jobs at once.
  const noteReports = [];
  if (!shouldStop()) {
    const byRunner = new Map();
    for (const w of workers) {
      const part = parts.find((p) => p.history.includes(w.id)) || null;
      let runId = w.id;
      if (exhausted.has(w.id)) runId = (part && part.history.at(-1) !== w.id && !exhausted.has(part.history.at(-1))) ? part.history.at(-1) : lead;
      if (exhausted.has(runId)) continue;
      if (!byRunner.has(runId)) byRunner.set(runId, []);
      byRunner.get(runId)[runId === w.id ? "unshift" : "push"]({ noteId: w.id, part });
    }
    await Promise.all([...byRunner].map(async ([runId, jobs]) => {
      for (const { noteId, part } of jobs) {
        const extra = await deliverNotes(noteId, runId, part);
        if (part && extra) part.report = (part.report || "") + extra;
        else if (extra) noteReports.push(`--- ${byId.get(runId).label} (your note) ---\n${capReport(extra)}`);
      }
    }));
  }

  const reports = parts.map((p) => `--- ${p.history.map((id) => byId.get(id).label).join(" → ") || "nobody"} (${p.status}) ---\n${capReport(p.report)}`).join("\n\n") + (noteReports.length ? `\n\n${noteReports.join("\n\n")}` : "");

  let verdict, review = "", v = { clear: true, notes: "" }, rounds = 0;
  let changes = await describeChanges(workdir, baseline);
  if (shouldStop()) {
    verdict = "STOPPED";
  } else if (parts.some((p) => p.status === "unfinished")) {
    verdict = "INCOMPLETE";
  } else if (parts.every((p) => p.status === "failed")) {
    verdict = "FAILED";
  } else {
    // 3. Lead (or a stand-in) checks, fixes small things and approves
    ui.print(`\n▶ Checking and approving… [${secs()}]`);
    const rev = await runOn(lead, "review", REVIEW_PROMPT(task, split, reports, changes.text, usable()));
    if (!rev) {
      verdict = "INCOMPLETE";
      review = "No login left to review (all hit their limits).";
    } else if (rev.r.code !== 0) {
      verdict = "FAILED";
      review = `The check itself failed:\n${capReport(rev.r.text)}`;
    } else {
      review = rev.r.text;
      v = parseVerdict(review);
      verdict = v.verdict;
      // 4. ≤ fixRounds parallel fix rounds, no re-review
      if (verdict !== "APPROVED" && fixRounds > 0) {
        const ids = usable().map((w) => w.id);
        const a = parseAssignments(review, ids, rev.id);
        if (!Object.values(a).some((n) => n.trim())) a[rev.id] = v.notes;
        const fixes = Object.entries(a).filter(([, n]) => n.trim()).map(([owner, notes]) => ({ owner, task: notes, files: [], tool: byId.get(owner).tool, status: "queued", history: [] }));
        ui.print(`\n▶ Fixing in parallel (${fixes.map((f) => byId.get(f.owner).label).join(" + ")})… [${secs()}]`);
        await schedule(fixes, "fix", (part, handover) => FIX_PROMPT(task, part, [], handover));
        rounds = 1;
        verdict = fixes.some((f) => f.status === "unfinished") ? "INCOMPLETE" : fixes.every((f) => f.status === "done") ? "FIXED" : "FAILED";
      }
    }
    changes = await describeChanges(workdir, baseline); // include the lead's own small fixes
    await save("review.md", review);
  }

  // Notes that never reached an agent (typed during the check, after q, or nobody left to run them).
  const undelivered = [];
  for (const w of workers) for (let n = takeNote(w.id); n; n = takeNote(w.id)) undelivered.push(`${w.label}: ${n}`);
  const unfinished = parts.filter((p) => p.status === "unfinished");
  const summary = [
    `# Team result: ${verdict}  (${secs()})`,
    "",
    `- Task: ${task.split("\n")[0]}`,
    `- In charge: ${byId.get(lead).label} · ${workers.length} login(s) worked at the same time`,
    ...parts.map((p) => `- Part (${p.status}): ${p.history.map((id) => byId.get(id).label).join(" → ") || "nobody"} — ${p.task.split("\n")[0].slice(0, 90)}`),
    exhausted.size ? `- Hit their usage limit: ${[...exhausted].map((id) => byId.get(id).label).join(", ")}` : "",
    unfinished.length ? `- Not done: all accounts hit their limits before ${unfinished.length} part(s) finished. Run again later or add another login.` : "",
    parts.some((p) => p.status === "failed") ? `- Failed parts: ${parts.filter((p) => p.status === "failed").length} — see build-*.log in the transcript.` : "",
    undelivered.length ? `- Notes not delivered (send them in a new task): ${undelivered.join(" | ")}` : "",
    `- Fix rounds: ${rounds}`,
    verdict === "FIXED" ? "- Fixes were applied after the review and not re-checked (fast mode)." : "",
    v.clear ? "" : "- Note: the reviewer's verdict was unclear (no APPROVED / CHANGES_REQUESTED line); treated as changes requested.",
    "",
    "## Files changed",
    changes.files.length ? changes.files.map((f) => `- ${f}`).join("\n") : "(none detected)",
    review ? `\n## Review\n${review}` : "",
  ].filter((l) => l !== "").join("\n");
  await save("summary.md", summary);
  ui.print(`\n${summary}\n\nTranscript: ${transcriptDir}`);
  return {
    verdict, transcriptDir, summary, verdictClear: v.clear, seconds: Math.round((Date.now() - t0) / 1000),
    parts: parts.map((p) => ({ task: p.task, owner: p.history.at(-1) || p.owner, status: p.status, history: p.history })),
    exhausted: [...exhausted],
  };
}

// ---- interactive wiring ----

// One headless agent run per call; output streams live, tagged per login. Never rejects: returns {text, code}.
export function headlessRunner(workers, workdir, sink = null) {
  const byId = new Map(workers.map((w) => [w.id, w]));
  return (id, phase, prompt) => new Promise((resolve) => {
    const w = byId.get(id);
    const outFile = path.join(w.session.dir, `last-${crypto.randomBytes(3).toString("hex")}.txt`);
    const { cmd, args, stdinText } = headlessCommand(w.tool, w.bin, { phase, workdir, outFile, prompt });
    const tag = tagFor(w, phase, Boolean(process.stdout.isTTY));
    let child;
    try {
      child = spawn(cmd, args, { cwd: workdir, env: toolEnv(w.tool, w.bin, w.session.env()), stdio: ["pipe", "pipe", "pipe"], shell: false });
    } catch (e) { return resolve({ text: `Could not start ${w.label}: ${e.message}`, code: 1 }); }
    trackChild(child);
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    let out = "", err = "";
    const pipe = (stream, out, add) => {
      let partial = "";
      stream.on("data", (d) => {
        add(String(d));
        if (sink) { sink(id, String(d)); return; } // split screen: raw output goes to this login's pane
        const lines = (partial + d).split("\n");
        partial = lines.pop();
        for (const l of lines) out.write(tag + l + "\n");
      });
      stream.on("end", () => { if (partial && !sink) out.write(tag + partial + "\n"); });
    };
    pipe(child.stdout, process.stdout, (d) => { out += d; });
    pipe(child.stderr, process.stderr, (d) => { err += d; });
    child.stdin.on("error", () => {});
    child.stdin.end(stdinText);
    child.on("error", (e) => resolve({ text: `Could not start ${w.label}: ${e.message}`, code: 1 }));
    child.on("close", async (code) => {
      if (code === 0 && w.tool === "codex") {
        try { return resolve({ text: await fs.readFile(outFile, "utf8"), code: 0 }); } catch { /* use stdout */ }
      }
      resolve({ text: code === 0 ? out : `${out}\n${err}`, code: code ?? 1, tail: `${err.slice(-4096)}\n${out.slice(-2048)}` });
    });
  });
}

async function readTask(ui) {
  ui.print("\nDescribe the task. Finish with a line containing only a dot (.)");
  ui.print("Or type @path/to/file.md to load the task from a file.");
  const lines = [];
  for (;;) {
    const l = await ui.ask(lines.length ? "" : ">");
    if (l === null || l.trim() === ".") break;
    if (!lines.length && l.startsWith("@")) return fs.readFile(path.resolve(l.slice(1).trim()), "utf8");
    lines.push(l);
  }
  return lines.join("\n").trim();
}

export async function runTeamMenu(vault, device, ui, deps) {
  const usableProfiles = vault.profiles().filter((p) => !(p.tool === "claude" && !p.secret));
  if (!usableProfiles.length) { ui.print("\nAdd Claude / Codex logins first (Manage logins)."); return; }
  const lastRaw = device.lastProfile?.team;
  const last = lastRaw && { ...lastRaw, members: (lastRaw.members || []).filter((id) => usableProfiles.some((p) => p.id === id)) };
  const firstUse = !last?.members?.length;
  const items = usableProfiles.map((p) => ({
    label: `${TOOL[p.tool]} · ${p.name} (${p.kind === "subscription" ? "subscription" : "API key"})`,
    value: p,
    checked: firstUse ? p.id === device.lastProfile?.[p.tool] || !vault.profiles(p.tool).some((q) => q.id === device.lastProfile?.[p.tool]) && p === vault.profiles(p.tool)[0] : last.members.includes(p.id),
  }));
  ui.print("\nTeam mode: every ticked login works AT THE SAME TIME. Everything is auto-approved; the in-charge login approves the result.");
  const chosen = await ui.chooseMany("Which logins join this task?", items, { min: 1 });
  if (!chosen) return;
  const workers = makeWorkers(chosen);
  let leadId = workers[0].id;
  if (workers.length > 1) {
    const lastLead = workers.find((w) => w.profile.id === last?.lead);
    leadId = await ui.choose("\nWhich login is in charge (splits the work, builds a part, approves)?",
      workers.map((w) => ({ label: w.label, value: w.id, hint: w === lastLead ? "last time" : undefined })),
      { defaultIndex: lastLead ? workers.indexOf(lastLead) : 0, allowQuit: true });
    if (!leadId) return;
  }
  const task = await readTask(ui);
  if (!task) { ui.print("No task given."); return; }

  // Prepare programs and sessions for every login at the same time.
  const tools = [...new Set(workers.map((w) => w.tool))];
  const bins = Object.fromEntries(await Promise.all(tools.map(async (t) => [t, await deps.ensureBinary(t)])));
  let dash = null, restore = null, removeHook = null, onOutErr = null, onCrash = null;
  try {
    // Open every session; if one fails, the others are still recorded so they get closed below.
    const opened = await Promise.allSettled(workers.map(async (w) => { w.bin = bins[w.tool]; w.session = await deps.openSession(vault, w.profile); }));
    const failed = opened.find((o) => o.status === "rejected");
    if (failed) throw failed.reason;
    const workdir = process.cwd();
    if (process.stdout.isTTY && process.stdin.isTTY) {
      // Split screen: one live pane per login.
      let stopping = false;
      dash = new Dashboard({
        onQuit: () => {
          if (stopping) { dash.stop(); process.kill(process.pid, "SIGTERM"); return; } // 2nd Ctrl+C: force the normal cleanup path
          stopping = true;
          dash.event("Stopping the team… (Ctrl+C again to force)");
          stopTrackedChildren();
        },
      });
      // A signal (terminal closed, kill) stops the team and restores the screen before anything is printed.
      removeHook = addStopHook(() => { stopping = true; dash.stop(); });
      onOutErr = () => {}; // a closed terminal must not crash the launcher mid-save
      process.stdout.on("error", onOutErr);
      onCrash = (e) => { dash.stop(); console.error(`\nBAGS launcher error: ${e?.stack || e}`); process.exit(1); };
      process.once("uncaughtException", onCrash);
      for (const w of workers) dash.addPane(w.id, w.label, w.color, w.id === leadId);
      restore = () => dash.stop();
      process.once("exit", restore);
      ui.mute?.(true);
      dash.start();
      const result = await runTeam({
        task, workers, leadId, workdir,
        ui: { print: (t) => dash.event(t) },
        runAgent: headlessRunner(workers, workdir, (id, text) => dash.write(id, text)),
        onStatus: (id, status, phase) => dash.setStatus(id, status, phase),
        takeNote: (id) => dash.takeNote(id),
        shouldStop: () => stopping,
      });
      dash.event(`Team finished: ${result.verdict} (${result.seconds}s)`);
      await dash.waitForEnter();
      dash.stop();
      ui.print(`\n${result.summary}\n\nTranscript: ${result.transcriptDir}`);
    } else {
      await runTeam({ task, workers, leadId, ui, workdir, runAgent: headlessRunner(workers, workdir) });
    }
  } finally {
    dash?.stop();
    ui.mute?.(false);
    if (restore) process.removeListener("exit", restore);
    removeHook?.();
    if (onOutErr) process.stdout.removeListener("error", onOutErr);
    if (onCrash) process.removeListener("uncaughtException", onCrash);
    await stopTrackedChildren();
    for (const w of workers) {
      if (!w.session) continue;
      try { await w.session.close(); } catch (e) { ui.print(`Couldn't save login ${w.label}: ${e.message}`); }
    }
    for (const t of tools) vault.setLastProfile(device.id, t, workers.find((w) => w.tool === t).profile.id);
    vault.setLastProfile(device.id, "team", { members: workers.map((w) => w.profile.id), lead: workers.find((w) => w.id === leadId).profile.id });
    await vault.save();
  }
}
