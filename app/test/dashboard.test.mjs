import { test } from "node:test";
import assert from "node:assert/strict";
import { renderScreen, stripAnsi, newBuffer, feed } from "../lib/dashboard.mjs";

const pane = (n, extra = {}) => ({ id: `w${n}`, n, label: `Claude·P${n}`, color: 209, lead: n === 1, status: "working", phase: "build", time: "0:42", buf: newBuffer(), scroll: 0, ...extra });
const state = (k, extra = {}) => ({ panes: Array.from({ length: k }, (_, i) => pane(i + 1)), zoom: null, event: "Building in parallel…", time: "1:12", prompt: null, ...extra });
const width = (l) => [...stripAnsi(l)].length;

test("2 panes side by side, exact width, headers", () => {
  const s = state(2);
  feed(s.panes[0].buf, "hello from one\n");
  const lines = renderScreen(s, 100, 30);
  assert.equal(lines.length, 30);
  for (const l of lines) assert.equal(width(l), 100, JSON.stringify(stripAnsi(l)));
  const plain = lines.map(stripAnsi);
  assert.match(plain[0], /┌.*1 Claude·P1 ★ · build · working 0:42.*┐┌.*2 Claude·P2 · build.*┐/);
  assert.ok(plain.some((l) => l.includes("hello from one")));
});

test("7 panes in 80x24 → compact list", () => {
  const s = state(7);
  feed(s.panes[6].buf, "last line of seven\n");
  const plain = renderScreen(s, 80, 24).map(stripAnsi);
  assert.ok(!plain.some((l) => /[┌└│]/.test(l)));
  for (let i = 1; i <= 7; i++) assert.ok(plain.some((l) => l.startsWith(`${i}) Claude·P${i}`)), `pane ${i}`);
  assert.ok(plain.some((l) => l.includes("last line of seven")));
});

test("7 panes in 200x60 → grid with every pane", () => {
  const plain = renderScreen(state(7), 200, 60).map(stripAnsi).join("\n");
  for (let i = 1; i <= 7; i++) assert.match(plain, new RegExp(`┌[─ ]*${i} Claude·P${i}`));
  for (const l of renderScreen(state(7), 200, 60)) assert.equal(width(l), 200);
});

test("zoom shows one pane; scroll shows earlier lines", () => {
  const s = state(3, { zoom: 2 });
  for (let i = 1; i <= 100; i++) feed(s.panes[2].buf, `line ${i}\n`);
  const z = renderScreen(s, 80, 24).map(stripAnsi);
  assert.match(z[0], /3 Claude·P3/);
  assert.ok(z.some((l) => l.includes("line 100")));
  assert.ok(!z.some((l) => l.includes("Claude·P1")));
  s.panes[2].scroll = 50;
  const up = renderScreen(s, 80, 24).map(stripAnsi);
  assert.ok(up.some((l) => l.includes("line 50")));
  assert.ok(!up.some((l) => l.includes("line 100")));
});

test("agent output: ANSI stripped, \\r overwrite, long lines wrapped, borders intact", () => {
  const s = state(1);
  feed(s.panes[0].buf, "\x1b[31mred\x1b[0m\nprogress 50%\rprogress 100%\n" + "x".repeat(500) + "\n");
  const lines = renderScreen(s, 60, 20);
  const plain = lines.map(stripAnsi);
  for (const l of lines) assert.equal(width(l), 60);
  assert.ok(plain.some((l) => l.includes("│red")));
  assert.ok(plain.some((l) => l.includes("progress 100%")));
  assert.ok(!plain.some((l) => l.includes("progress 50%")));
  assert.ok(plain.filter((l) => /x{30}/.test(l)).length >= 5);
});

test("footer: event, keys, time; note prompt", () => {
  const plain = renderScreen(state(2), 100, 30).map(stripAnsi);
  assert.match(plain[28], /Building in parallel/);
  assert.match(plain[29], /zoom.*n note.*q stop.*1:12/);
  const p = renderScreen(state(2, { prompt: "Note for 2 (Claude·P2): use tailwind_" }), 100, 30).map(stripAnsi);
  assert.match(p[29], /Note for 2 \(Claude·P2\): use tailwind_/);
});

test("buffer keeps at most 2000 lines", () => {
  const b = newBuffer();
  for (let i = 0; i < 2500; i++) feed(b, `l${i}\n`);
  assert.equal(b.lines.length, 2000);
  assert.equal(b.lines[0], "l500");
});

// ---------- controller ----------
import { PassThrough } from "node:stream";
import { Dashboard } from "../lib/dashboard.mjs";

function fakeTTY() {
  const input = new PassThrough();
  input.isTTY = true;
  input.setRawMode = (on) => { input.raw = on; return input; };
  let out = "";
  const output = { isTTY: true, columns: 100, rows: 30, write: (s) => { out += s; return true; }, on() {}, off() {}, removeListener() {} };
  return { input, output, out: () => out, reset: () => { out = ""; } };
}
const press = async (t, s) => { t.input.write(s); await new Promise((r) => setTimeout(r, 5)); };

test("start/stop: alt screen + cursor, restored once, raw mode off", async () => {
  const t = fakeTTY();
  const d = new Dashboard({ input: t.input, output: t.output });
  d.addPane("a", "Claude·A", 209, true);
  d.start();
  assert.match(t.out(), /\x1b\[\?1049h/);
  assert.equal(t.input.raw, true);
  t.reset();
  d.stop();
  d.stop();
  assert.equal(t.out().match(/\x1b\[\?1049l/g).length, 1);
  assert.match(t.out(), /\x1b\[\?25h/);
  assert.equal(t.input.raw, false);
});

test("keys: zoom toggle, note entry, quit confirm, Ctrl+C", async () => {
  const t = fakeTTY();
  let quits = 0;
  const d = new Dashboard({ input: t.input, output: t.output, onQuit: () => quits++ });
  d.addPane("a", "Claude·A", 209, true);
  d.addPane("b", "Codex·B", 75, false);
  d.start();
  await press(t, "2");
  assert.equal(d.state.zoom, 1);
  await press(t, "2");
  assert.equal(d.state.zoom, null);
  await press(t, "n");
  await press(t, "1");
  await press(t, "use tailwind");
  assert.match(d.state.prompt, /Note for 1 \(Claude·A\): use tailwind/);
  await press(t, "\r");
  assert.equal(d.state.prompt, null);
  assert.equal(d.takeNote("a"), "use tailwind");
  assert.equal(d.takeNote("a"), null);
  await press(t, "q");
  await press(t, "n");
  assert.equal(quits, 0);
  await press(t, "q");
  await press(t, "y");
  assert.equal(quits, 1);
  await press(t, "\x03");
  assert.equal(quits, 2);
  d.stop();
});

test("waitForEnter resolves on Enter (also enhanced-keyboard Enter)", async () => {
  const t = fakeTTY();
  const d = new Dashboard({ input: t.input, output: t.output });
  d.addPane("a", "A", 1, true);
  d.start();
  let done = false;
  const p = d.waitForEnter().then(() => { done = true; });
  await press(t, "x");
  assert.equal(done, false);
  await press(t, "\x1b[13u");
  await p;
  assert.equal(done, true);
  d.stop();
});

test("redraws are throttled", async () => {
  const t = fakeTTY();
  const d = new Dashboard({ input: t.input, output: t.output, fps: 20 });
  d.addPane("a", "A", 1, true);
  d.start();
  const before = d.renders;
  for (let i = 0; i < 100; i++) d.write("a", `line ${i}\n`);
  await new Promise((r) => setTimeout(r, 60));
  assert.ok(d.renders - before <= 3, `renders ${d.renders - before}`);
  assert.ok(d.state.panes[0].buf.lines.includes("line 99"));
  d.stop();
});

test("statuses and events update panes", () => {
  const t = fakeTTY();
  const d = new Dashboard({ input: t.input, output: t.output });
  d.addPane("a", "A", 1, true);
  d.setStatus("a", "done ✔", "build");
  d.event("Checking and approving…");
  assert.equal(d.state.panes[0].status, "done ✔");
  assert.equal(d.state.event, "Checking and approving…");
});

test("a note typed after the team finished is not silently dropped", async () => {
  const t = fakeTTY();
  const d = new Dashboard({ input: t.input, output: t.output });
  d.addPane("a", "A", 1, true);
  d.start();
  d.waitForEnter();
  await press(t, "n");
  await press(t, "1");
  await press(t, "late idea");
  await press(t, "\r");
  assert.equal(d.takeNote("a"), null);
  assert.match(d.state.event, /already finished/i);
  d.stop();
});

// ---------- review fixes ----------
import { displayWidth } from "../lib/dashboard.mjs";

test("R4: wide characters keep every row exactly the window width", () => {
  assert.equal(displayWidth("中文"), 4);
  assert.equal(displayWidth("🚀"), 2);
  assert.equal(displayWidth("é"), 1);
  const s = state(2);
  feed(s.panes[0].buf, "中文输出测试 🚀👍 mixed text 漢字漢字漢字漢字漢字漢字漢字漢字漢字漢字漢字漢字漢字\n");
  s.panes[1].label = "Claude·小明";
  for (const [c, r] of [[80, 24], [100, 30], [61, 20]]) {
    for (const l of renderScreen(s, c, r)) assert.equal(displayWidth(stripAnsi(l)), c, `${c}x${r}: ${stripAnsi(l)}`);
  }
});

test("R4: each row is drawn at its own position", () => {
  const t = fakeTTY();
  const d = new Dashboard({ input: t.input, output: t.output });
  d.addPane("a", "A", 1, true);
  d.start();
  t.reset();
  d.render();
  assert.match(t.out(), /\x1b\[1;1H/);
  assert.match(t.out(), /\x1b\[30;1H/);
  d.stop();
});

test("hold screen: q then y or Ctrl+C also closes it", async () => {
  const t = fakeTTY();
  const d = new Dashboard({ input: t.input, output: t.output });
  d.addPane("a", "A", 1, true);
  d.start();
  const p = d.waitForEnter();
  await press(t, "\x03");
  await p;
  d.stop();
});

test("CRLF split across chunks keeps the line", () => {
  const b = newBuffer();
  feed(b, "line one\r");
  feed(b, "\nline two\n");
  assert.deepEqual(b.lines, ["line one", "line two"]);
});

test("scroll stops at the top of the output", async () => {
  const t = fakeTTY();
  const d = new Dashboard({ input: t.input, output: t.output });
  d.addPane("a", "A", 1, true);
  d.start();
  for (let i = 0; i < 40; i++) d.write("a", `l${i}\n`);
  await press(t, "1");
  for (let i = 0; i < 50; i++) await press(t, "\x1b[5~");
  assert.ok(d.state.panes[0].scroll <= 40, `scroll ${d.state.panes[0].scroll}`);
  const plain = renderScreen(d.state, 100, 30).map(stripAnsi);
  assert.ok(plain.some((l) => l.includes("l0")));
  d.stop();
});
