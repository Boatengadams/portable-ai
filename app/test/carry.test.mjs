import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { exportConversation, importConversation, resumeArgs, claudeProjectName } from "../lib/carry.mjs";

const tmp = () => fs.mkdtemp(path.join(os.tmpdir(), "bags-carry-"));
const put = async (f, data) => { await fs.mkdir(path.dirname(f), { recursive: true }); await fs.writeFile(f, data); };

test("claude project folder name", () => {
  assert.equal(claudeProjectName("/home/u/my proj"), "-home-u-my-proj");
  assert.equal(claudeProjectName("C:\\Users\\DELL\\team-test"), "C--Users-DELL-team-test");
});

test("claude: exact folder is carried over", async () => {
  const from = await tmp(), to = await tmp();
  await put(path.join(from, "projects", "-home-u-my-proj", "a.jsonl"), '{"cwd":"/home/u/my proj"}\n');
  await put(path.join(from, "projects", "-home-u-other", "b.jsonl"), "x");
  const b = await exportConversation("claude", from, "/home/u/my proj");
  assert.deepEqual(b.files.map((f) => f.rel), ["projects/-home-u-my-proj/a.jsonl"]);
  await importConversation(to, b);
  assert.equal(await fs.readFile(path.join(to, "projects", "-home-u-my-proj", "a.jsonl"), "utf8"), '{"cwd":"/home/u/my proj"}\n');
});

test("claude: falls back to the folder whose transcript mentions the cwd", async () => {
  const from = await tmp();
  await put(path.join(from, "projects", "weird-name", "s.jsonl"), '{"type":"user","cwd":"C:\\\\Users\\\\DELL\\\\x"}\n');
  const b = await exportConversation("claude", from, "C:\\Users\\DELL\\x");
  assert.deepEqual(b.files.map((f) => f.rel), ["projects/weird-name/s.jsonl"]);
});

test("codex: newest rollout for this folder only", async () => {
  const from = await tmp(), to = await tmp();
  const a = path.join(from, "sessions", "2026", "12", "10", "rollout-a.jsonl");
  const b = path.join(from, "sessions", "2026", "12", "11", "rollout-b.jsonl");
  const other = path.join(from, "sessions", "2026", "12", "11", "rollout-c.jsonl");
  await put(a, '{"payload":{"cwd":"/w"}}\n');
  await put(b, '{"payload":{"cwd":"/w"}}\nnewer\n');
  await put(other, '{"payload":{"cwd":"/elsewhere"}}\n');
  const t = Date.now() / 1000;
  await fs.utimes(a, t - 100, t - 100);
  await fs.utimes(b, t - 50, t - 50);
  await fs.utimes(other, t, t);
  const bundle = await exportConversation("codex", from, "/w");
  assert.deepEqual(bundle.files.map((f) => f.rel), ["sessions/2026/12/11/rollout-b.jsonl"]);
  await importConversation(to, bundle);
  await fs.access(path.join(to, "sessions", "2026", "12", "11", "rollout-b.jsonl"));
});

test("nothing found → null", async () => {
  const from = await tmp();
  assert.equal(await exportConversation("claude", from, "/x"), null);
  assert.equal(await exportConversation("codex", from, "/x"), null);
});

test("unsafe paths are never written", async () => {
  const to = await tmp();
  await assert.rejects(importConversation(to, { files: [{ rel: "../evil", data: Buffer.from("x") }] }));
});

test("resume args", () => {
  assert.deepEqual(resumeArgs("claude"), ["--continue"]);
  assert.deepEqual(resumeArgs("codex"), ["resume", "--last"]);
});
