// Team split screen: one live pane per login, drawn with plain ANSI so it works on Windows, Linux and macOS.

// ---------- text helpers ----------

const ANSI = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]|[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g;
export const stripAnsi = (s) => String(s).replace(ANSI, "");

// Terminal cell width of a character: CJK/emoji take 2 cells, combining marks/joiners take 0.
const ZERO = [[0x300, 0x36f], [0x483, 0x489], [0x591, 0x5bd], [0x610, 0x61a], [0x64b, 0x65f], [0x1ab0, 0x1aff], [0x1dc0, 0x1dff], [0x200b, 0x200f], [0x20d0, 0x20ff], [0xfe00, 0xfe0f], [0xfe20, 0xfe2f], [0xe0100, 0xe01ef]];
const WIDE = [[0x1100, 0x115f], [0x231a, 0x231b], [0x2329, 0x232a], [0x23e9, 0x23ec], [0x23f0, 0x23f0], [0x23f3, 0x23f3], [0x25fd, 0x25fe], [0x2614, 0x2615], [0x2648, 0x2653], [0x267f, 0x267f], [0x2693, 0x2693], [0x26a1, 0x26a1], [0x26aa, 0x26ab], [0x26bd, 0x26be], [0x26c4, 0x26c5], [0x26ce, 0x26ce], [0x26d4, 0x26d4], [0x26ea, 0x26ea], [0x26f2, 0x26f3], [0x26f5, 0x26f5], [0x26fa, 0x26fa], [0x26fd, 0x26fd], [0x2705, 0x2705], [0x270a, 0x270b], [0x2728, 0x2728], [0x274c, 0x274c], [0x274e, 0x274e], [0x2753, 0x2755], [0x2757, 0x2757], [0x2795, 0x2797], [0x27b0, 0x27b0], [0x27bf, 0x27bf], [0x2b1b, 0x2b1c], [0x2b50, 0x2b50], [0x2b55, 0x2b55], [0x2e80, 0x303e], [0x3041, 0x33ff], [0x3400, 0x4dbf], [0x4e00, 0x9fff], [0xa000, 0xa4cf], [0xa960, 0xa97f], [0xac00, 0xd7a3], [0xf900, 0xfaff], [0xfe10, 0xfe19], [0xfe30, 0xfe6f], [0xff00, 0xff60], [0xffe0, 0xffe6], [0x1f300, 0x1f64f], [0x1f680, 0x1f6ff], [0x1f900, 0x1f9ff], [0x1fa70, 0x1faff], [0x20000, 0x3fffd]];
const inRanges = (cp, r) => { for (const [a, b] of r) { if (cp < a) return false; if (cp <= b) return true; } return false; };
const cellWidth = (ch) => { const cp = ch.codePointAt(0); if (cp === 0x200d || inRanges(cp, ZERO)) return 0; return inRanges(cp, WIDE) ? 2 : 1; };

export function displayWidth(s) { let w = 0; for (const ch of String(s)) w += cellWidth(ch); return w; }
const vlen = (s) => displayWidth(stripAnsi(s));

// Cut/pad a plain string to exactly `w` terminal cells (a wide char that would straddle the edge becomes a space).
function fit(s, w, fill = " ") {
  let out = "", used = 0;
  for (const ch of String(s)) {
    const cw = cellWidth(ch);
    if (used + cw > w) break;
    out += ch;
    used += cw;
  }
  return out + fill.repeat(Math.max(0, w - used));
}

function wrap(line, w) {
  if (!line) return [""];
  const out = [];
  let cur = "", used = 0;
  for (const ch of line) {
    const cw = cellWidth(ch);
    if (used + cw > w) { out.push(cur); cur = ""; used = 0; }
    cur += ch;
    used += cw;
  }
  out.push(cur);
  return out;
}

// ---------- per-pane output buffer (handles \r progress updates) ----------

const MAX_LINES = 2000;
const MAX_LINE = 8192;
export const newBuffer = () => ({ lines: [], cur: "", cr: false });

export function feed(buf, text) {
  // strip escape sequences but keep \r / \n, which drive line handling below
  const raw = String(text).replace(/\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]/g, "").replace(/\t/g, "  ");
  // A \r at the very end of a chunk may be the first half of a Windows \r\n: decide on the next chunk.
  if (buf.cr && raw.length) { buf.cr = false; if (raw[0] !== "\n") buf.cur = ""; }
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === "\n") { buf.lines.push(buf.cur); buf.cur = ""; continue; }
    if (ch === "\r") {
      if (i === raw.length - 1) { buf.cr = true; continue; }
      if (raw[i + 1] === "\n") continue;
      buf.cur = "";
      continue;
    }
    if (ch < " " || ch === "\x7f") continue;
    buf.cur += ch;
    if (buf.cur.length > MAX_LINE) buf.cur = buf.cur.slice(-MAX_LINE);
  }
  if (buf.lines.length > MAX_LINES) buf.lines.splice(0, buf.lines.length - MAX_LINES);
}

// Last `h` wrapped rows of a buffer, `scroll` rows up from the bottom.
function tail(buf, w, h, scroll = 0) {
  const all = buf.cur ? [...buf.lines, buf.cur] : buf.lines;
  const rev = []; // rows from the bottom up
  const need = h + scroll;
  for (let i = all.length - 1; i >= 0 && rev.length < need; i--) {
    const wr = wrap(all[i], w);
    for (let j = wr.length - 1; j >= 0; j--) rev.push(wr[j]);
  }
  const rows = rev.reverse();
  const end = Math.max(0, rows.length - scroll);
  return rows.slice(Math.max(0, end - h), end);
}

const lastLine = (buf) => buf.cur || [...buf.lines].reverse().find((l) => l.trim()) || "";

// ---------- layout ----------

const header = (p) => `${p.n} ${p.label}${p.lead ? " ★" : ""} · ${p.phase} · ${p.status}${p.time ? ` ${p.time}` : ""}`;
const color = (p, s) => (p.color ? `\x1b[38;5;${p.color}m${s}\x1b[0m` : s);

function box(p, w, h) {
  const inner = w - 2;
  const top = color(p, `┌${fit(` ${header(p)} `, inner, "─")}┐`);
  const body = tail(p.buf, inner, h - 2, p.scroll).map((l) => `│${fit(l, inner)}│`);
  while (body.length < h - 2) body.push(`│${" ".repeat(inner)}│`);
  return [top, ...body, color(p, `└${"─".repeat(inner)}┘`)];
}

const MIN_W = 30;
const MIN_H = 6;

function grid(n, cols, rows) {
  let best = null;
  for (let c = 1; c <= n; c++) {
    const r = Math.ceil(n / c);
    const w = Math.floor(cols / c);
    const h = Math.floor(rows / r);
    if (w < MIN_W || h < MIN_H) continue;
    // terminal cells are ~twice as tall as wide: prefer panes that look square-ish
    const score = Math.min(w / 2, h);
    if (!best || score > best.score) best = { c, r, w, h, score };
  }
  return best;
}

function split(total, parts) {
  const base = Math.floor(total / parts);
  return Array.from({ length: parts }, (_, i) => base + (i < total % parts ? 1 : 0));
}

export function renderScreen(state, cols, rows) {
  const avail = Math.max(1, rows - 2);
  const panes = state.panes;
  let body;
  if (state.zoom != null && panes[state.zoom]) {
    body = box(panes[state.zoom], cols, avail);
  } else {
    const g = grid(panes.length, cols, avail);
    if (!g) {
      body = panes.map((p) => fit(`${p.n}) ${p.label}${p.lead ? " ★" : ""} · ${p.phase} · ${p.status}${p.time ? ` ${p.time}` : ""} · ${lastLine(p.buf)}`, cols));
    } else {
      body = [];
      const heights = split(avail, g.r);
      for (let r = 0; r < g.r; r++) {
        const rowPanes = panes.slice(r * g.c, r * g.c + g.c);
        const widths = split(cols, g.c);
        const boxes = rowPanes.map((p, i) => box(p, widths[i], heights[r]));
        const used = widths.slice(0, rowPanes.length).reduce((a, b) => a + b, 0);
        for (let y = 0; y < heights[r]; y++) body.push(boxes.map((b) => b[y]).join("") + " ".repeat(cols - used));
      }
    }
  }
  while (body.length < avail) body.push(" ".repeat(cols));
  body = body.slice(0, avail);
  const n = panes.length;
  const keys = state.zoom != null
    ? `${state.zoom + 1} back to grid · PgUp/PgDn scroll · n note · q stop team`
    : `1-${n} zoom · n note · q stop team`;
  const right = `time ${state.time}`;
  const footer2 = state.prompt ? fit(state.prompt, cols) : fit(`${fit(keys, Math.max(0, cols - right.length - 1))} ${right}`, cols);
  return [...body, `\x1b[7m${fit(` ${state.event || ""}`, cols)}\x1b[0m`, footer2];
}

export { vlen as visibleLength };

export function totalRows(buf, w) {
  const all = buf.cur ? [...buf.lines, buf.cur] : buf.lines;
  let n = 0;
  for (const l of all) n += wrap(l, w).length;
  return n;
}

// ---------- controller ----------

const fmtTime = (ms) => { const s = Math.max(0, Math.floor(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };
const ENTER = /^(\r|\n|\x1b\[13(;\d+)?u)$/;

export class Dashboard {
  constructor({ input = process.stdin, output = process.stdout, onQuit = () => {}, fps = 10, now = Date.now } = {}) {
    this.input = input;
    this.output = output;
    this.onQuit = onQuit;
    this.interval = Math.round(1000 / fps);
    this.now = now;
    this.state = { panes: [], zoom: null, event: "", time: "0:00", prompt: null };
    this.notes = new Map();
    this.renders = 0;
    this.mode = "grid"; // grid | pickNote | typeNote | confirmQuit
    this.noteFor = null;
    this.noteText = "";
    this.enterWaiters = [];
    this.timer = null;
    this.ticker = null;
    this.running = false;
    this.onData = (d) => this.key(String(d));
    this.onResize = () => this.render();
  }

  addPane(id, label, color, lead) {
    this.state.panes.push({ id, n: this.state.panes.length + 1, label, color, lead, status: "waiting", phase: "", time: "", since: null, buf: newBuffer(), scroll: 0 });
    this.schedule();
  }

  pane(id) { return this.state.panes.find((p) => p.id === id); }

  write(id, text) { const p = this.pane(id); if (p) { feed(p.buf, text); this.schedule(); } }

  setStatus(id, status, phase) {
    const p = this.pane(id);
    if (!p) return;
    if (status === "working" && p.status !== "working") p.since = this.now();
    p.status = status;
    if (phase) p.phase = phase;
    this.schedule();
  }

  event(text) { this.state.event = String(text).replace(/\s+/g, " ").trim(); this.schedule(); }

  takeNote(id) {
    const n = this.notes.get(id);
    if (!n?.length) return null;
    this.notes.delete(id);
    return n.join("\n");
  }

  hasNotes() { return [...this.notes.values()].some((n) => n.length); }

  start() {
    if (this.running) return;
    this.running = true;
    this.started = this.now();
    this.output.write("\x1b[<99u\x1b[>4;0m\x1b[?2004l\x1b[?1049h\x1b[?25l\x1b[2J");
    this.input.setRawMode?.(true);
    this.input.setEncoding?.("utf8");
    this.input.on("data", this.onData);
    this.input.resume?.();
    this.output.on?.("resize", this.onResize);
    this.ticker = setInterval(() => this.schedule(), 1000);
    this.ticker.unref?.();
    this.render();
  }

  stop() {
    if (!this.running) return;
    this.running = false;
    clearTimeout(this.timer);
    clearInterval(this.ticker);
    this.timer = null;
    this.input.removeListener("data", this.onData);
    this.input.setRawMode?.(false);
    this.input.pause?.();
    this.output.removeListener?.("resize", this.onResize);
    this.output.write("\x1b[0m\x1b[?25h\x1b[?1049l");
  }

  waitForEnter() {
    this.mode = "grid";
    this.state.prompt = "Finished — look around (number = zoom), then press Enter for the summary.";
    this.schedule();
    return new Promise((resolve) => this.enterWaiters.push(resolve));
  }

  schedule() {
    if (!this.running || this.timer) return;
    this.timer = setTimeout(() => { this.timer = null; this.render(); }, this.interval);
  }

  render() {
    if (!this.running) return;
    const now = this.now();
    this.state.time = fmtTime(now - this.started);
    for (const p of this.state.panes) p.time = p.status === "working" && p.since ? fmtTime(now - p.since) : "";
    const cols = this.output.columns || 80;
    const rows = this.output.rows || 24;
    const lines = renderScreen(this.state, cols, rows);
    // Position every row explicitly so one odd row can never push the others down,
    // and never write the bottom-right cell (some terminals scroll when you do).
    lines[lines.length - 1] = fit(stripAnsi(lines[lines.length - 1]), cols - 1);
    this.output.write(lines.map((l, i) => `\x1b[${i + 1};1H${l}`).join(""));
    this.renders++;
  }

  key(s) {
    // Several keys can arrive in one chunk (typing fast / pasting).
    const tokens = s.match(/\x1b\[[0-9;]*[~u]|\x1b\[[A-D]|\x1b.|[\s\S]/g) || [];
    for (const k of tokens) this.handleKey(k);
    this.schedule();
  }

  quit() {
    this.onQuit();
    const ws = this.enterWaiters.splice(0); // also leaves the "press Enter" screen
    ws.forEach((r) => r());
  }

  handleKey(k) {
    const panes = this.state.panes;
    if (k === "\x03") { this.quit(); return; }
    if (this.enterWaiters.length && ENTER.test(k) && this.mode === "grid") {
      const ws = this.enterWaiters.splice(0);
      this.state.prompt = null;
      ws.forEach((r) => r());
      return;
    }
    if (this.mode === "confirmQuit") {
      this.mode = "grid";
      this.state.prompt = this.enterWaiters.length ? "Finished — look around (number = zoom), then press Enter for the summary." : null;
      if (/^y$/i.test(k)) this.quit();
      return;
    }
    if (this.mode === "pickNote") {
      const n = Number(k);
      if (Number.isInteger(n) && n >= 1 && n <= panes.length) {
        this.noteFor = panes[n - 1];
        this.noteText = "";
        this.mode = "typeNote";
        this.state.prompt = `Note for ${n} (${this.noteFor.label}): _`;
      } else { this.mode = "grid"; this.state.prompt = null; }
      return;
    }
    if (this.mode === "typeNote") {
      if (ENTER.test(k)) {
        const text = this.noteText.trim();
        if (text && this.enterWaiters.length) {
          this.event("The team has already finished — start a new Team task to use that note.");
        } else if (text) {
          const list = this.notes.get(this.noteFor.id) || [];
          list.push(text);
          this.notes.set(this.noteFor.id, list);
          this.event(`Note queued for ${this.noteFor.label} — delivered after its current step`);
        }
        this.mode = "grid";
        this.state.prompt = this.enterWaiters.length ? "Finished — look around (number = zoom), then press Enter for the summary." : null;
      } else if (k === "\x1b" || k === "\x1b\x1b") { this.mode = "grid"; this.state.prompt = null; }
      else if (k === "\x7f" || k === "\b") this.noteText = [...this.noteText].slice(0, -1).join("");
      else if (!k.startsWith("\x1b") && k >= " ") this.noteText += k;
      if (this.mode === "typeNote") this.state.prompt = `Note for ${this.noteFor.n} (${this.noteFor.label}): ${this.noteText}_`;
      return;
    }
    // grid / zoom
    const n = Number(k);
    if (Number.isInteger(n) && n >= 1 && n <= panes.length) {
      this.state.zoom = this.state.zoom === n - 1 ? null : n - 1;
      return;
    }
    if (k === "n") { this.mode = "pickNote"; this.state.prompt = `Send a note to which agent? (1-${panes.length}, Esc = cancel)`; return; }
    if (k === "q") { this.mode = "confirmQuit"; this.state.prompt = "Stop the whole team now? (y/N)"; return; }
    if (this.state.zoom != null) {
      const p = panes[this.state.zoom];
      const page = Math.max(1, (this.output.rows || 24) - 4);
      const max = Math.max(0, totalRows(p.buf, (this.output.columns || 80) - 2) - Math.max(1, (this.output.rows || 24) - 4));
      if (k === "\x1b[5~") p.scroll = Math.min(max, p.scroll + page);
      else if (k === "\x1b[6~") p.scroll = Math.max(0, p.scroll - page);
      else if (k === "\x1b[A") p.scroll = Math.min(max, p.scroll + 1);
      else if (k === "\x1b[B") p.scroll = Math.max(0, p.scroll - 1);
      else if (k === "\x1b" || k === "\x1b\x1b") this.state.zoom = null;
    }
  }
}
