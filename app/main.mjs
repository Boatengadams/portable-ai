// BAGS Portable AI — entry point. Started by start.sh / start.bat.
import fs from "node:fs";
import path from "node:path";
import { bagsRoot, cacheRoot, detectTarget, osLabel, UnsupportedPlatformError } from "./lib/platform.mjs";
import { Vault, VaultDamagedError, WrongPasswordError, DuplicateNameError, VaultLockedError } from "./lib/vault.mjs";
import { getDeviceInfo } from "./lib/device.mjs";
import { ensureBinary, RuntimeMissingError, toolEnv } from "./lib/runtime.mjs";
import { openSession, cleanStaleSessions, recoverStaleSessions, installSignalCleanup } from "./lib/session.mjs";
import { interactiveCommand, statusCommand } from "./lib/agents.mjs";
import { createUI } from "./lib/ui.mjs";
import { addLogin, runInteractive, pickProfile } from "./lib/logins.mjs";
import { runTeamMenu } from "./lib/team.mjs";
import { installShortcut, removeShortcut, shortcutStatus } from "./lib/shortcut.mjs";
import { exportConversation, importConversation, resumeArgs } from "./lib/carry.mjs";
import os from "node:os";

const TOOL = { claude: "Claude", codex: "Codex" };
const kindLabel = (p) => (p.kind === "subscription" ? "subscription" : "API key");
const day = (iso) => (iso ? iso.slice(0, 10) : "never");

async function unlockVault(ui, dir) {
  const rescue = await Vault.findRecovery(dir);
  if (rescue) {
    ui.print("\nThe vault file is missing, but a backup of your logins was found on this USB.");
    ui.print("(This usually happens when the USB was pulled out while saving.)");
    if (await ui.confirm("Restore it?", false)) {
      await Vault.restoreFrom(dir, rescue);
      ui.print("Restored.");
    } else if (!(await ui.confirm("Start a NEW empty vault instead? Your old logins will be unusable.", true))) {
      return null;
    }
  }
  if (!(await Vault.exists(dir))) {
    ui.print("\nNo login vault on this USB yet. Let's create one.");
    ui.print("Choose a master password. It protects every saved login on this USB.");
    ui.print("There is NO way to recover it if you forget it.\n");
    for (;;) {
      const a = await ui.askHidden("New master password (min 8 characters):");
      if (a === null) return null;
      if (a.length < 8) { ui.print("Too short."); continue; }
      const b = await ui.askHidden("Type it again:");
      if (a !== b) { ui.print("They don't match. Try again."); continue; }
      const v = await Vault.create(dir, a);
      ui.print("Vault created.\n");
      return v;
    }
  }
  let restored = false;
  for (let attempt = 1; attempt <= 3; attempt++) {
    const pw = await ui.askHidden("Master password:");
    if (pw === null) return null;
    try {
      return await Vault.open(dir, pw);
    } catch (e) {
      if (e instanceof WrongPasswordError) {
        ui.print(`Wrong password${attempt < 3 ? ", try again." : "."}`);
        if (attempt === 3) ui.print("If you are sure the password is right, the vault file may be damaged — ask for help before deleting anything.");
        continue;
      }
      if (e instanceof VaultDamagedError) {
        if (e.hasBackup && !restored && (await ui.confirm("The vault file is damaged. Restore the last backup? (the damaged file is kept aside)", false))) {
          await Vault.restoreBackup(dir);
          restored = true;
          attempt--;
          continue;
        }
        ui.print("The vault is damaged and was not changed. Ask for help before deleting anything.");
        return null;
      }
      throw e;
    }
  }
  return null;
}

async function registerDevice(ui, vault, info) {
  let d = vault.device(info.id);
  if (!d) {
    ui.print(`New computer detected (${info.hostname}).`);
    const name = (await ui.ask("Name this computer:", { default: info.hostname })) || info.hostname;
    d = vault.upsertDevice(info.id, { name, hostname: info.hostname, os: info.os, arch: info.arch });
  } else {
    d = vault.upsertDevice(info.id, { hostname: info.hostname, os: info.os, arch: info.arch });
  }
  await vault.save();
  return d;
}

const scOpts = () => ({ platform: process.platform, home: os.homedir(), env: process.env });

async function addShortcut(ui) {
  try {
    const r = await installShortcut(bagsRoot(), scOpts());
    ui.print(`\n✔ Done. From now on, open a terminal in any folder and type:  bags`);
    if (r.pathAdded) ui.print(`  (open a NEW terminal window first — ${r.rcFile} was updated)`);
  } catch (e) {
    ui.print(`Couldn't add the bags command: ${e.message}`);
  }
}

// Offer the one-word `bags` command once per computer.
async function offerShortcut(ui, vault, device) {
  if (device.shortcut === "declined" || (await shortcutStatus(scOpts())).installed) return;
  ui.print("\nTip: I can add a 'bags' command to this computer, so next time you just type  bags  in any folder.");
  if (await ui.confirm("Add the bags command?", false)) await addShortcut(ui);
  else { device.shortcut = "declined"; ui.print("OK — you can add it later in Manage devices."); }
  await vault.save();
}

async function launchTool(ui, vault, tool, device, deps, forwardArgs) {
  let profile = await pickProfile(ui, vault, tool, device, deps);
  if (!profile) return;
  const bin = await ensureBinary(tool);
  const cwd = process.cwd();
  let args = forwardArgs;
  let carried = null; // conversation brought over from the previous login
  for (;;) {
    if (tool === "claude" && !profile.secret) {
      ui.print(`Login "${profile.name}" was never finished (no token saved). Delete it in Manage logins and add it again.`);
      return;
    }
    const others = () => vault.profiles(tool).filter((p) => p.id !== profile.id && !(tool === "claude" && !p.secret));
    const session = await openSession(vault, profile);
    let bundle = null, code = 0, quick = false, resumeFailed = false;
    try {
      if (carried) {
        try { await importConversation(session.home, carried); } catch (e) {
          ui.print(`Couldn't bring the conversation over (${e.message}) — starting a fresh session.`);
          carried = null;
          args = forwardArgs;
        }
      }
      ui.print(`\nStarting ${TOOL[tool]} as "${profile.name}" in ${cwd}${carried ? " (continuing the conversation)" : ""}\n`);
      const { cmd, args: argv } = interactiveCommand(tool, bin, args);
      const started = Date.now();
      code = await runInteractive(cmd, argv, { env: toolEnv(tool, bin, session.env()), cwd, ui });
      quick = Date.now() - started < 5000;
      resumeFailed = Boolean(carried) && code !== 0 && quick;
      if (code !== 0 && !resumeFailed) ui.print(`\n${TOOL[tool]} closed with exit code ${code}${quick ? " right after starting — run it again; if it repeats, check Manage logins → Check login status" : ""}.`);
      // Only read the conversation if switching is possible (it can be large).
      if (others().length) bundle = await exportConversation(tool, session.home, cwd).catch(() => null);
    } finally {
      await session.close();
      vault.setLastProfile(device.id, tool, profile.id);
      await vault.save();
      ui.print(`\n${TOOL[tool]} login "${profile.name}" saved and locked.`);
    }
    if (resumeFailed) {
      // e.g. Codex ties conversations to the account that started them.
      ui.print(`${TOOL[tool]} couldn't continue that conversation with "${profile.name}" — starting a fresh session with this login.`);
      carried = null;
      args = forwardArgs;
      continue;
    }
    // Offer to carry on with another login of the same tool (e.g. this one hit its usage limit).
    if (!others().length || !(await ui.confirm(`Continue this conversation with another ${TOOL[tool]} login?`))) return;
    const list = others();
    const next = list.length === 1 ? list[0] : await ui.choose(`\nWhich ${TOOL[tool]} login?`,
      list.map((p) => ({ label: `${p.name} (${kindLabel(p)})`, value: p })), { defaultIndex: 0, allowQuit: true });
    if (!next) return;
    profile = next;
    if (bundle) { carried = bundle; args = [...resumeArgs(tool), ...forwardArgs]; } else {
      ui.print("Couldn't find the conversation — starting a fresh session with the other login.");
      carried = null;
      args = forwardArgs;
    }
  }
}

async function manageLogins(ui, vault, deps) {
  for (;;) {
    const items = vault.profiles().map((p) => ({ label: `${TOOL[p.tool]} · ${p.name} (${kindLabel(p)})`, value: p, hint: `last used ${day(p.lastUsedAt)}` }));
    items.push({ label: "+ Add Claude login", value: "add-claude" }, { label: "+ Add Codex login", value: "add-codex" });
    const c = await ui.choose("\nSaved logins:", items, { allowQuit: true });
    if (!c) return;
    if (c === "add-claude" || c === "add-codex") { await addLogin(vault, c.slice(4), { ui, ...deps }); continue; }
    const act = await ui.choose(`\n${TOOL[c.tool]} · ${c.name}:`, [
      { label: "Check login status", value: "check" },
      { label: "Rename", value: "rename" },
      { label: "Delete", value: "delete" },
    ], { allowQuit: true });
    if (act === "check") {
      const bin = await deps.ensureBinary(c.tool);
      const session = await deps.openSession(vault, c);
      try {
        const { cmd, args } = statusCommand(c.tool, bin);
        ui.print("");
        const code = await runInteractive(cmd, args, { env: toolEnv(c.tool, bin, session.env()), cwd: session.home, ui });
        ui.print(code === 0 ? "Login is set up. (A real request is still needed to prove the key/token is accepted.)" : "Not logged in — delete this login and add it again.");
      } finally {
        await session.close({ save: false });
      }
    } else if (act === "rename") {
      const n = await ui.ask("New name:");
      if (!n) continue;
      try { vault.renameProfile(c.id, n); await vault.save(); ui.print("Renamed."); } catch (e) {
        if (e instanceof DuplicateNameError) ui.print(e.message); else throw e;
      }
    } else if (act === "delete") {
      ui.print(`This removes "${c.name}" and its history from this USB only (your account itself is not affected).`);
      const typed = await ui.ask("Type the login name to confirm:");
      if (typed === c.name) { await vault.deleteProfile(c.id); ui.print("Deleted."); } else ui.print("Not deleted.");
    }
  }
}

async function manageDevices(ui, vault, here) {
  for (;;) {
    const items = vault.devices().map((d) => {
      const names = ["claude", "codex"].map((t) => vault.profile(d.lastProfile?.[t])?.name).filter(Boolean).join(", ");
      return {
        label: `${d.name} — ${osLabel(d.os)} ${d.arch}${d.id === here.id ? " (this computer)" : ""}`,
        value: d,
        hint: `last seen ${day(d.lastSeen)}${names ? `, logins: ${names}` : ""}`,
      };
    });
    const d = await ui.choose("\nComputers this USB has been used on:", items, { allowQuit: true });
    if (!d) return;
    if (d.id === here.id) {
      const has = (await shortcutStatus(scOpts())).installed;
      const act = await ui.choose(`\n${d.name} (this computer):`, [
        { label: "Rename", value: "rename" },
        { label: has ? "Remove the 'bags' command" : "Add the 'bags' command (start from any folder)", value: has ? "rm-sc" : "add-sc" },
      ], { allowQuit: true });
      if (act === "add-sc") { delete d.shortcut; await addShortcut(ui); await vault.save(); }
      if (act === "rm-sc") { await removeShortcut(scOpts()); d.shortcut = "declined"; await vault.save(); ui.print("Removed."); }
      if (act === "rename") {
        const n = await ui.ask("New name:");
        if (n) { vault.renameDevice(d.id, n); await vault.save(); }
      }
      continue;
    }
    const act = await ui.choose(`\n${d.name}:`, [{ label: "Rename", value: "rename" }, { label: "Forget", value: "forget" }], { allowQuit: true });
    if (act === "rename") {
      const n = await ui.ask("New name:");
      if (n) { vault.renameDevice(d.id, n); await vault.save(); }
    } else if (act === "forget" && (await ui.confirm(`Forget "${d.name}"?`))) {
      vault.forgetDevice(d.id);
      await vault.save();
    }
  }
}

async function changePassword(ui, vault) {
  const cur = await ui.askHidden("Current master password:");
  try { await Vault.open(vault.dir, cur ?? ""); } catch { ui.print("Wrong password."); return; }
  const a = await ui.askHidden("New master password (min 8 characters):");
  if (!a || a.length < 8) { ui.print("Too short — not changed."); return; }
  if ((await ui.askHidden("Type it again:")) !== a) { ui.print("They don't match — not changed."); return; }
  await vault.changePassword(a);
  ui.print("Master password changed.");
}

export async function main() {
  const ui = createUI();
  let target;
  try { target = detectTarget(); } catch (e) {
    if (e instanceof UnsupportedPlatformError) { console.error(e.message); process.exit(1); }
    throw e;
  }
  installSignalCleanup();
  const info = getDeviceInfo();
  ui.print(`\nBAGS Portable AI · ${osLabel()} ${process.arch} · ${info.hostname}`);
  ui.print(`Working folder: ${process.cwd()}`);

  const vaultDir = path.join(bagsRoot(), "vault");
  const vault = await unlockVault(ui, vaultDir);
  if (!vault) { await cleanStaleSessions(cacheRoot()); ui.print("Bye."); return; }
  const recovered = await recoverStaleSessions(vault, cacheRoot());
  if (recovered) ui.print(`Recovered ${recovered} login session(s) left open by a crash.`);
  try {
    await Vault.acquireLock(vaultDir, { deviceId: info.id, hostname: info.hostname });
  } catch (e) {
    if (!(e instanceof VaultLockedError)) throw e;
    ui.print(`\n${e.message}`);
    ui.print("Using two launchers at once can lose logins or settings changed in the other one.");
    if (!(await ui.confirm("Open anyway?", true))) { ui.print("Bye."); return; }
    await Vault.acquireLock(vaultDir, { deviceId: info.id, hostname: info.hostname }, { force: true });
  }
  process.on("exit", () => {
    try {
      const lf = path.join(vaultDir, ".lock");
      if (JSON.parse(fs.readFileSync(lf, "utf8")).pid === process.pid) fs.rmSync(lf, { force: true });
    } catch { /* gone */ }
  });
  const device = await registerDevice(ui, vault, info);
  await offerShortcut(ui, vault, device);
  ui.print(`Device: "${device.name}" (${target})`);

  const deps = { runInteractive, openSession, ensureBinary };
  const forwardArgs = process.argv.slice(2);

  for (;;) {
    const lastName = (t) => vault.profile(vault.device(device.id)?.lastProfile?.[t])?.name;
    const hint = (t) => (lastName(t) ? `last used here: "${lastName(t)}"` : undefined);
    const c = await ui.choose("\nWhat do you want to run?", [
      { label: "Claude", value: "claude", hint: hint("claude") },
      { label: "Codex", value: "codex", hint: hint("codex") },
      { label: "Team (Claude + Codex)", value: "team" },
      { label: "Manage logins", value: "logins" },
      { label: "Manage devices", value: "devices" },
      { label: "Change master password", value: "password" },
    ], { defaultIndex: 0, allowQuit: true });
    if (!c) break;
    try {
      if (c === "claude" || c === "codex") await launchTool(ui, vault, c, vault.device(device.id), deps, forwardArgs);
      else if (c === "team") await runTeamMenu(vault, vault.device(device.id), ui, deps);
      else if (c === "logins") await manageLogins(ui, vault, deps);
      else if (c === "devices") await manageDevices(ui, vault, device);
      else if (c === "password") await changePassword(ui, vault);
    } catch (e) {
      if (e instanceof RuntimeMissingError) ui.print(`\n${e.message}`);
      else ui.print(`\nSomething went wrong: ${e.message}`);
    }
  }
  ui.print("Logins locked. Bye.");
  process.exit(0);
}

main().catch((e) => {
  console.error(`\nBAGS launcher error: ${e.message}`);
  process.exit(1);
});
