// Minimal terminal UI with an injectable {input, output} so it can be tested and paused for child processes.

export function createUI({ input = process.stdin, output = process.stdout } = {}) {
  let buffer = "";
  let ended = false;
  let listening = false;
  let rawHandler = null;
  let muted = false; // another screen (Team split view) owns the keyboard
  const waiters = [];

  function pump() {
    while (waiters.length) {
      const i = buffer.indexOf("\n");
      if (i >= 0) {
        const line = buffer.slice(0, i).replace(/\r$/, "");
        buffer = buffer.slice(i + 1);
        waiters.shift()(line);
      } else if (ended) {
        const rest = buffer;
        buffer = "";
        waiters.shift()(rest.length ? rest : null);
      } else {
        return;
      }
    }
    if (!waiters.length && !ended) input.pause();
  }

  function listen() {
    if (listening) return;
    listening = true;
    input.setEncoding?.("utf8");
    input.on("data", (d) => { if (muted) return; if (rawHandler) return rawHandler(d); buffer += d; pump(); });
    input.on("end", () => { ended = true; pump(); });
  }

  function readLine() {
    listen();
    return new Promise((resolve) => {
      waiters.push(resolve);
      if (!ended) input.resume();
      pump();
    });
  }

  const print = (s = "") => output.write(`${s}\n`);

  async function ask(question, { default: def } = {}) {
    output.write(def !== undefined && def !== "" ? `${question} [${def}] ` : `${question} `);
    const line = await readLine();
    if (line === null) return def ?? null;
    const v = line.trim();
    return v === "" && def !== undefined ? def : v;
  }

  // Hidden input in raw mode. Understands bracketed paste and the "enhanced keyboard" codes some
  // programs (e.g. claude setup-token) leave the terminal in: ESC[13u = Enter, ESC[99;5u = Ctrl+C.
  function askHidden(question) {
    if (!input.isTTY || typeof input.setRawMode !== "function") return ask(question);
    output.write(`${question} `);
    listen();
    return new Promise((resolve) => {
      let value = "";
      let esc = null; // collected escape sequence, null when not inside one
      input.setRawMode(true);
      const finish = (v) => {
        rawHandler = null;
        input.setRawMode(false);
        input.pause();
        output.write("\n");
        resolve(v);
      };
      const enter = () => finish(value);
      const cancel = () => {
        output.write("\nCancelled.");
        finish(null);
        process.emit("SIGINT", "SIGINT");
      };
      const backspace = () => { if (value.length) { value = value.slice(0, -1); output.write("\b \b"); } };
      const addChar = (c) => { value += c; output.write("*"); };
      const sequence = (seq) => {
        let m;
        if (/^\[13(;\d+)?u$/.test(seq)) return enter();
        if (/^\[99;5u$/.test(seq)) return cancel();
        if (/^\[(127|8)(;\d+)?u$/.test(seq)) return backspace();
        if ((m = /^\[(\d+)(;1)?u$/.exec(seq)) && Number(m[1]) >= 32 && Number(m[1]) < 127) return addChar(String.fromCharCode(Number(m[1])));
        // anything else (arrows, paste markers [200~ / [201~, focus events…) is ignored
      };
      rawHandler = (chunk) => {
        for (const c of String(chunk)) {
          if (rawHandler === null) return;
          if (esc !== null) {
            if (esc === "" && c !== "[" && c !== "O") { esc = null; continue; } // Alt+key: ignore
            esc += c;
            if (esc.length > 1 && /[@-~]/.test(c)) { const seq = esc; esc = null; sequence(seq); }
            continue;
          }
          if (c === "\x1b") { esc = ""; continue; }
          if (c === "\r" || c === "\n") return enter();
          if (c === "\u0003") return cancel();
          if (c === "\u007f" || c === "\b") backspace();
          else if (c >= " ") addChar(c);
        }
      };
      input.resume();
    });
  }

  async function confirm(question, defaultNo = true) {
    const a = await ask(`${question} ${defaultNo ? "[y/N]" : "[Y/n]"}`);
    if (a === null || a === "") return !defaultNo;
    return /^y(es)?$/i.test(a);
  }

  async function choose(title, items, { defaultIndex, allowQuit = false } = {}) {
    for (;;) {
      if (title) print(title);
      items.forEach((it, i) => print(`  ${String(i + 1).padStart(2)}) ${it.label}${it.hint ? `   (${it.hint})` : ""}`));
      if (allowQuit) print("   q) Back / Quit");
      const def = defaultIndex !== undefined && items[defaultIndex] ? String(defaultIndex + 1) : undefined;
      output.write(def ? `Choose [${def}]: ` : "Choose: ");
      const line = await readLine();
      if (line === null) return null;
      const a = line.trim() || def || "";
      if (allowQuit && /^q(uit)?$/i.test(a)) return null;
      const n = Number(a);
      if (Number.isInteger(n) && n >= 1 && n <= items.length) return items[n - 1].value;
      print("Please type a number from the list.");
    }
  }

  // Checklist: numbers toggle, a = all, n = none, Enter accepts, q = back.
  async function chooseMany(title, items, { min = 1 } = {}) {
    const on = items.map((it) => Boolean(it.checked));
    for (;;) {
      if (title) print(title);
      items.forEach((it, i) => print(`  ${String(i + 1).padStart(2)}) [${on[i] ? "x" : " "}] ${it.label}${it.hint ? `   (${it.hint})` : ""}`));
      print("  Type numbers to tick/untick (e.g. 1 3), a = all, n = none, q = back. Press Enter when done.");
      output.write("> ");
      const line = await readLine();
      if (line === null) return null;
      const a = line.trim().toLowerCase();
      if (a === "q") return null;
      if (a === "") {
        const picked = items.filter((_, i) => on[i]).map((it) => it.value);
        if (picked.length >= min) return picked;
        print(`Tick at least ${min}.`);
        continue;
      }
      if (a === "a") { on.fill(true); continue; }
      if (a === "n") { on.fill(false); continue; }
      const nums = a.split(/[\s,]+/).map(Number);
      if (nums.some((n) => !Number.isInteger(n) || n < 1 || n > items.length)) { print("Please type numbers from the list."); continue; }
      for (const n of nums) on[n - 1] = !on[n - 1];
    }
  }

  function pauseInput() { input.pause(); }

  function mute(on) {
    listen();
    muted = Boolean(on);
    if (on) input.resume(); // keep draining: keys meant for the other screen are thrown away
    else { buffer = ""; if (!waiters.length) input.pause(); }
  }

  return { print, ask, askHidden, confirm, choose, chooseMany, pauseInput, mute };
}

// Undo terminal modes an agent may leave on when it exits: enhanced keyboard (kitty / modifyOtherKeys),
// bracketed paste, focus reporting, hidden cursor. Without this, Enter/Ctrl+C arrive as escape codes.
export function resetTerminal(out = process.stdout) {
  if (!out?.isTTY) return;
  out.write("\x1b[<99u\x1b[>4;0m\x1b[?2004l\x1b[?1004l\x1b[?25h");
}
