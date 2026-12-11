import fs from "node:fs/promises";
import path from "node:path";
import { spawn } from "node:child_process";
import { DuplicateNameError } from "./vault.mjs";
import { setChildActive } from "./session.mjs";
import { toolEnv } from "./runtime.mjs";
import { resetTerminal } from "./ui.mjs";

const TOOL_LABEL = { claude: "Claude", codex: "Codex" };
const SUB_LABEL = { claude: "Subscription (Claude Pro / Max account)", codex: "Subscription (ChatGPT Plus / Pro account)" };

// Run a CLI attached to this terminal. Ctrl+C goes to the child, not to the launcher.
export function runInteractive(cmd, args, { env, cwd, stdinText, ui } = {}) {
  ui?.pauseInput?.();
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      env, cwd,
      stdio: stdinText !== undefined ? ["pipe", "inherit", "inherit"] : "inherit",
      shell: false,
      windowsHide: false,
    });
    setChildActive(child);
    if (stdinText !== undefined) child.stdin.end(stdinText);
    child.on("error", (e) => { setChildActive(null); reject(new Error(`Could not start ${path.basename(cmd)}: ${e.message}`)); });
    child.on("exit", (code, signal) => { setChildActive(null); resetTerminal(); resolve(code ?? (signal ? 1 : 0)); });
  });
}

async function askName(vault, tool, ui) {
  for (;;) {
    const name = await ui.ask(`Name for this ${TOOL_LABEL[tool]} login (e.g. personal, work):`);
    if (!name) return null;
    if (vault.profiles(tool).some((p) => p.name.toLowerCase() === name.toLowerCase())) {
      ui.print(`A ${TOOL_LABEL[tool]} login named "${name}" already exists. Pick another name.`);
      continue;
    }
    return name;
  }
}

async function askKey(ui, { prefix, label }) {
  for (let i = 0; i < 3; i++) {
    const key = await ui.askHidden(`Paste the ${label} (input hidden):`);
    if (!key) return null;
    if (key.trim().startsWith(prefix)) return key.trim();
    ui.print(`That doesn't look right — it should start with "${prefix}".`);
  }
  return null;
}

async function hasAuthJson(home) {
  try { await fs.access(path.join(home, "auth.json")); return true; } catch { return false; }
}

export async function addLogin(vault, tool, { ui, runInteractive: run = runInteractive, openSession, ensureBinary }) {
  const name = await askName(vault, tool, ui);
  if (!name) return null;
  const kind = await ui.choose("What kind of login?", [
    { label: SUB_LABEL[tool], value: "subscription" },
    { label: tool === "claude" ? "API key (Anthropic Console)" : "API key (OpenAI Platform)", value: "apikey" },
  ], { defaultIndex: 0, allowQuit: true });
  if (!kind) return null;

  if (tool === "claude" && kind === "apikey") {
    const key = await askKey(ui, { prefix: "sk-ant-", label: "Anthropic API key" });
    if (!key) return null;
    const p = vault.addProfile({ tool, name, kind, secret: key });
    await vault.save();
    ui.print(`Saved Claude login "${name}".`);
    return p;
  }

  let p;
  try {
    p = vault.addProfile({ tool, name, kind, pending: true });
  } catch (e) {
    if (e instanceof DuplicateNameError) { ui.print(e.message); return null; }
    throw e;
  }
  let session;
  try {
    const bin = await ensureBinary(tool);
    session = await openSession(vault, p);
    const opts = { env: toolEnv(tool, bin, session.env()), cwd: session.home, ui };

    if (tool === "claude") {
      ui.print("\nClaude will open a browser sign-in and then print a long-lived token (starts with sk-ant-).");
      ui.print("Copy that token — you will paste it here next.\n");
      await run(bin, ["setup-token"], opts);
      const token = await askKey(ui, { prefix: "sk-ant-", label: "token Claude just showed" });
      if (!token) throw new Error("No token pasted.");
      p.secret = token;
      delete p.pending;
      await session.close({ save: false });
    } else if (kind === "subscription") {
      ui.print("\nCodex will open a ChatGPT sign-in in your browser.\n");
      await run(bin, ["login"], opts);
      if (!(await hasAuthJson(session.home))) throw new Error("Codex sign-in did not finish.");
      delete p.pending;
      await session.close();
    } else {
      const key = await askKey(ui, { prefix: "sk-", label: "OpenAI API key" });
      if (!key) throw new Error("No API key given.");
      await run(bin, ["login", "--with-api-key"], { ...opts, stdinText: key });
      if (!(await hasAuthJson(session.home))) throw new Error("Codex did not accept the API key.");
      delete p.pending;
      await session.close();
    }
    await vault.save();
    ui.print(`Saved ${TOOL_LABEL[tool]} login "${name}".`);
    return p;
  } catch (e) {
    ui.print(`Login not saved: ${e.message}`);
    if (session) await session.close({ save: false });
    await vault.deleteProfile(p.id);
    return null;
  }
}

const kindLabel = (p) => (p.kind === "subscription" ? "subscription" : "API key");

// Choose a saved login for `tool`, last-used-on-this-device first, or add a new one.
export async function pickProfile(ui, vault, tool, device, deps) {
  const last = device?.lastProfile?.[tool];
  const list = vault.profiles(tool);
  list.sort((a, b) => (a.id === last ? -1 : b.id === last ? 1 : 0));
  const items = list.map((p) => ({ label: `${p.name} (${kindLabel(p)})`, value: p, hint: p.id === last ? "last used here" : undefined }));
  items.push({ label: `+ Add new ${TOOL_LABEL[tool]} login`, value: "add" });
  const choice = await ui.choose(`\n${TOOL_LABEL[tool]} — choose a login:`, items, { defaultIndex: 0, allowQuit: true });
  if (choice === "add") return addLogin(vault, tool, { ui, ...deps });
  return choice;
}
