import { test } from "node:test";
import assert from "node:assert/strict";
import { isLimitError, makeWorkers, tagFor } from "../lib/workers.mjs";

test("isLimitError", () => {
  assert.equal(isLimitError("Error: You've hit your usage limit", 1), true);
  assert.equal(isLimitError("HTTP 429 Too Many Requests", 1), false); // transient, not an account limit
  assert.equal(isLimitError("insufficient_quota", 2), true);
  assert.equal(isLimitError("rate limit", 0), false);
  assert.equal(isLimitError("syntax error", 1), false);
  assert.equal(isLimitError("port 4290 busy", 1), false);
});

test("makeWorkers ids are unique, readable slugs", () => {
  const p = (tool, name) => ({ id: name + tool, tool, name });
  const w = makeWorkers([p("claude", "Bags"), p("claude", "Work Acc!"), p("claude", "bags"), p("codex", "Adams"), p("codex", "★")]);
  assert.deepEqual(w.map((x) => x.id), ["claude-bags", "claude-work-acc", "claude-bags-2", "codex-adams", "codex-login"]);
  assert.equal(w[0].tool, "claude");
  assert.equal(w[0].label, "Claude·Bags");
});

test("tagFor", () => {
  const [w] = makeWorkers([{ id: "1", tool: "claude", name: "Bags" }]);
  assert.equal(tagFor(w, "build", false), "[Claude·Bags · build] ");
  assert.match(tagFor(w, "build", true), /^\x1b\[38;5;\d+m\[Claude·Bags · build\]\x1b\[0m $/);
});
