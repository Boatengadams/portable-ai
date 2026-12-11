import { test } from "node:test";
import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { createUI } from "../lib/ui.mjs";

function io(text) {
  const input = new PassThrough();
  const output = new PassThrough();
  let out = "";
  output.on("data", (d) => { out += d; });
  input.end(text);
  return { input, output, out: () => out };
}

const items = [{ label: "One", value: 1 }, { label: "Two", value: 2 }];

test("choose default on Enter", async () => {
  const ui = createUI(io("\n"));
  assert.equal(await ui.choose("Pick", items, { defaultIndex: 0 }), 1);
});

test("choose re-asks on invalid then accepts", async () => {
  const s = io("9\n2\n");
  const ui = createUI(s);
  assert.equal(await ui.choose("Pick", items), 2);
  assert.match(s.out(), /number from the list/);
});

test("choose q quits", async () => {
  const ui = createUI(io("q\n"));
  assert.equal(await ui.choose("Pick", items, { allowQuit: true }), null);
});

test("choose returns null at end of input", async () => {
  const ui = createUI(io(""));
  assert.equal(await ui.choose("Pick", items), null);
});

test("ask, default, hidden on non-TTY, confirm", async () => {
  const ui = createUI(io("hello\n\nsecret\ny\n\n"));
  assert.equal(await ui.ask("Name?"), "hello");
  assert.equal(await ui.ask("Host?", { default: "kali" }), "kali");
  assert.equal(await ui.askHidden("Password:"), "secret");
  assert.equal(await ui.confirm("Sure?"), true);
  assert.equal(await ui.confirm("Sure?"), false);
});

function ttyIO(chunks) {
  const input = new PassThrough();
  input.isTTY = true;
  input.setRawMode = () => input;
  const output = new PassThrough();
  let out = "";
  output.on("data", (d) => { out += d; });
  setImmediate(async () => { for (const c of chunks) { input.write(c); await new Promise((r) => setTimeout(r, 5)); } });
  return { input, output, out: () => out };
}

test("hidden input: bracketed paste and enhanced-keyboard Enter", async () => {
  const ui = createUI(ttyIO(["\x1b[200~sk-ant-oat01-abc\x1b[201~", "\x1b[13u"]));
  assert.equal(await ui.askHidden("Token:"), "sk-ant-oat01-abc");
});

test("hidden input: kitty Enter with modifiers, stray escapes ignored, backspace", async () => {
  const ui = createUI(ttyIO(["ab\x1b[Dc\x7f", "d\x1b[13;1u"]));
  assert.equal(await ui.askHidden("Pw:"), "abd");
});

test("hidden input: enhanced-keyboard Ctrl+C cancels with a message", async () => {
  const io = ttyIO(["x", "\x1b[99;5u"]);
  const ui = createUI(io);
  let fired = false;
  const onSig = () => { fired = true; };
  process.once("SIGINT", onSig);
  const r = await Promise.race([ui.askHidden("Pw:"), new Promise((res) => setTimeout(() => res("timeout"), 300))]);
  process.removeListener("SIGINT", onSig);
  assert.equal(fired, true);
  assert.equal(r, null);
  assert.match(io.out(), /Cancelled/);
});

test("resetTerminal turns off modes agents leave behind", async () => {
  const { resetTerminal } = await import("../lib/ui.mjs");
  let out = "";
  resetTerminal({ isTTY: true, write: (s) => { out += s; } });
  for (const seq of ["\x1b[<99u", "\x1b[>4;0m", "\x1b[?2004l", "\x1b[?25h"]) assert.ok(out.includes(seq), JSON.stringify(seq));
  let none = "";
  resetTerminal({ isTTY: false, write: (s) => { none += s; } });
  assert.equal(none, "");
});

const many = [{ label: "A", value: "a", checked: true }, { label: "B", value: "b" }, { label: "C", value: "c", checked: true }];

test("chooseMany: Enter keeps pre-ticked", async () => {
  const ui = createUI(io("\n"));
  assert.deepEqual(await ui.chooseMany("Who?", many.map((x) => ({ ...x }))), ["a", "c"]);
});

test("chooseMany: toggle, all, none, minimum, quit", async () => {
  const fresh = () => many.map((x) => ({ ...x }));
  assert.deepEqual(await createUI(io("2\n\n")).chooseMany("Who?", fresh()), ["a", "b", "c"]);
  assert.deepEqual(await createUI(io("1, 3\n2\n\n")).chooseMany("Who?", fresh()), ["b"]);
  assert.deepEqual(await createUI(io("n\na\n\n")).chooseMany("Who?", fresh()), ["a", "b", "c"]);
  const s = io("n\n\n1\n\n");
  assert.deepEqual(await createUI(s).chooseMany("Who?", fresh()), ["a"]);
  assert.match(s.out(), /at least 1/);
  assert.equal(await createUI(io("q\n")).chooseMany("Who?", fresh()), null);
  assert.equal(await createUI(io("")).chooseMany("Who?", fresh()), null);
});

test("mute: keys typed while muted never reach later prompts", async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const ui = createUI({ input, output });
  const first = ui.ask("A?");
  input.write("one\n");
  assert.equal(await first, "one");
  ui.mute(true);
  input.write("2\n2\nn1hello\r");
  await new Promise((r) => setTimeout(r, 10));
  ui.mute(false);
  const next = ui.ask("B?");
  input.write("real\n");
  assert.equal(await next, "real");
});
