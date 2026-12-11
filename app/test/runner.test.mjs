// End-to-end: real child processes (fake agent scripts) through headlessRunner + runTeam.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { headlessRunner, runTeam } from "../lib/team.mjs";

const tmp = () => fs.mkdtemp(path.join(os.tmpdir(), "bags-run-"));

test("real processes: parallel build, limit handover, approve", { skip: process.platform === "win32" }, async () => {
  const dir = await tmp();
  const workdir = await tmp();
  // Fake "claude": reads the prompt on stdin; answers split/review; builds by writing a file named after the login.
  const fake = async (name, script) => { const f = path.join(dir, name); await fs.writeFile(f, `#!/bin/sh\n${script}\n`, { mode: 0o755 }); return f; };
  const claudeA = await fake("claude-a", `p=$(cat); case "$p" in
    *"Reply with ONLY this JSON"*) echo '{"summary":"s","parts":[{"owner":"claude-a","task":"part A","files":["a.txt"]},{"owner":"claude-b","task":"part B","files":["b.txt"]}]}';;
    *"in charge of approval"*) echo APPROVED;;
    *) sleep 0.3; date +%s%N > "$PWD/a.started"; echo built-a > a.txt; echo done A;; esac`);
  const claudeB = await fake("claude-b", `cat >/dev/null; echo "Error: You've hit your usage limit" >&2; exit 1`);
  const claudeC = await fake("claude-c", `p=$(cat); echo "$p" | grep -q "continue from the current state" && echo built-by-c > b.txt; echo done`);
  const session = (d) => ({ dir: d, env: () => ({ ...process.env }) });
  const workers = [
    { id: "claude-a", tool: "claude", label: "Claude·a", color: 209, bin: claudeA, session: session(dir) },
    { id: "claude-b", tool: "claude", label: "Claude·b", color: 75, bin: claudeB, session: session(dir) },
    { id: "claude-c", tool: "claude", label: "Claude·c", color: 114, bin: claudeC, session: session(dir) },
  ];
  const r = await runTeam({ task: "make a and b", workers, leadId: "claude-a", ui: { print() {} }, workdir, runAgent: headlessRunner(workers, workdir) });
  assert.equal(r.verdict, "APPROVED");
  assert.deepEqual(r.exhausted, ["claude-b"]);
  assert.equal(await fs.readFile(path.join(workdir, "a.txt"), "utf8"), "built-a\n");
  assert.equal(await fs.readFile(path.join(workdir, "b.txt"), "utf8"), "built-by-c\n");
  assert.deepEqual(r.parts.find((p) => p.task === "part B").history, ["claude-b", "claude-c"]);
});
