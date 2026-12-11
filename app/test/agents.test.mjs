import { test } from "node:test";
import assert from "node:assert/strict";
import { interactiveCommand, headlessCommand, statusCommand } from "../lib/agents.mjs";

const o = { workdir: "/w d", outFile: "/o/last.txt", prompt: "do it" };

test("interactive forwards args", () => {
  assert.deepEqual(interactiveCommand("claude", "/b/claude", ["--resume"]), { cmd: "/b/claude", args: ["--resume"] });
});

test("interactive codex runs without the shared background server", () => {
  assert.deepEqual(interactiveCommand("codex", "/b/codex", []), { cmd: "/b/codex", args: ["--no-daemon"] });
  assert.deepEqual(interactiveCommand("codex", "/b/codex", ["resume", "--last"]).args, ["--no-daemon", "resume", "--last"]);
  assert.deepEqual(interactiveCommand("codex", "/b/codex", ["--no-daemon"]).args, ["--no-daemon"]);
});

test("claude headless: approve-all, effort by phase, prompt on stdin", () => {
  assert.deepEqual(headlessCommand("claude", "/b/claude", { ...o, phase: "split" }),
    { cmd: "/b/claude", args: ["-p", "--dangerously-skip-permissions", "--output-format", "text", "--effort", "low"], stdinText: "do it" });
  for (const phase of ["build", "review", "fix"]) {
    assert.deepEqual(headlessCommand("claude", "/b/claude", { ...o, phase }).args,
      ["-p", "--dangerously-skip-permissions", "--output-format", "text", "--effort", "medium"]);
  }
});

test("codex headless: approve-all, effort by phase", () => {
  assert.deepEqual(headlessCommand("codex", "/b/codex", { ...o, phase: "split" }),
    { cmd: "/b/codex", args: ["exec", "--dangerously-bypass-approvals-and-sandbox", "--skip-git-repo-check", "-c", 'model_reasoning_effort="low"', "-C", "/w d", "-o", "/o/last.txt", "-"], stdinText: "do it" });
  assert.deepEqual(headlessCommand("codex", "/b/codex", { ...o, phase: "build" }).args.slice(3, 5), ["-c", 'model_reasoning_effort="medium"']);
});

test("login status commands", () => {
  assert.deepEqual(statusCommand("claude", "/b/claude"), { cmd: "/b/claude", args: ["auth", "status", "--text"] });
});
