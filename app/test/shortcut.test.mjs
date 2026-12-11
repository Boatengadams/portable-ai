import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { posixShim, windowsShim, installShortcut, shortcutStatus, removeShortcut } from "../lib/shortcut.mjs";

const tmp = () => fs.mkdtemp(path.join(os.tmpdir(), "bags-sc-"));

async function fakeStick(parent, name = "BAGS") {
  const d = path.join(parent, name);
  await fs.mkdir(path.join(d, "app"), { recursive: true });
  await fs.writeFile(path.join(d, "app", "main.mjs"), "");
  await fs.writeFile(path.join(d, "start.sh"), 'echo "started from $0 with: $*"\n');
  return d;
}

test("windows shim searches every drive letter and forwards args", () => {
  const s = windowsShim("E:\\BAGS");
  assert.match(s, /for %%D in \(D E F G H I J K L M N O P Q R S T U V W X Y Z\)/);
  assert.match(s, /\\BAGS\\start\.bat" %\*/);
  assert.match(s, /E:\\BAGS/);
  assert.match(s, /Plug in the BAGS USB/);
  assert.ok(s.includes("\r\n"), "CRLF line endings");
});

test("posix shim finds the stick at its known path and forwards args", { skip: process.platform === "win32" }, async () => {
  const stick = await fakeStick(await tmp(), "stick dir");
  const shim = path.join(await tmp(), "bags");
  await fs.writeFile(shim, posixShim(stick));
  const out = execFileSync("sh", [shim, "--resume", "a b"]).toString();
  assert.match(out, /started from .*stick dir\/start\.sh with: --resume a b/);
});

test("posix shim finds the stick at a new mount point", { skip: process.platform === "win32" }, async () => {
  const media = await tmp();
  const moved = await fakeStick(path.join(media, "BAGSGRAPHIC"));
  const shim = path.join(await tmp(), "bags");
  await fs.writeFile(shim, posixShim("/nowhere/BAGS"));
  const out = execFileSync("sh", [shim], { env: { ...process.env, BAGS_SEARCH: `${media}/*/BAGS` } }).toString();
  assert.ok(out.includes(path.join(moved, "start.sh")), out);
});

test("posix shim explains when the stick is missing", { skip: process.platform === "win32" }, async () => {
  const shim = path.join(await tmp(), "bags");
  await fs.writeFile(shim, posixShim("/nowhere/BAGS"));
  let err;
  try { execFileSync("sh", [shim], { env: { ...process.env, BAGS_SEARCH: "/nonexistent/*/BAGS" }, stdio: "pipe" }); } catch (e) { err = e; }
  assert.equal(err.status, 1);
  assert.match(err.stderr.toString(), /Plug in the BAGS USB/);
});

test("install / status / remove on Linux puts bags in ~/.local/bin and adds PATH line once", async () => {
  const home = await tmp();
  await fs.writeFile(path.join(home, ".zshrc"), "# mine\n");
  const env = { HOME: home, PATH: "/usr/bin", SHELL: "/usr/bin/zsh" };
  assert.equal((await shortcutStatus({ platform: "linux", home, env })).installed, false);
  const r = await installShortcut("/media/BAGS", { platform: "linux", home, env });
  assert.equal(r.file, path.join(home, ".local", "bin", "bags"));
  assert.equal((await fs.stat(r.file)).mode & 0o111, 0o111);
  assert.equal(r.pathAdded, true);
  await installShortcut("/media/BAGS", { platform: "linux", home, env });
  const rc = await fs.readFile(path.join(home, ".zshrc"), "utf8");
  assert.equal(rc.match(/>>> bags-portable PATH/g).length, 1);
  assert.equal((await shortcutStatus({ platform: "linux", home, env })).installed, true);
  await removeShortcut({ platform: "linux", home, env });
  await assert.rejects(fs.access(r.file));
  assert.doesNotMatch(await fs.readFile(path.join(home, ".zshrc"), "utf8"), /bags-portable/);
});

test("no PATH change needed when ~/.local/bin is already on PATH", async () => {
  const home = await tmp();
  const env = { HOME: home, PATH: `/usr/bin:${home}/.local/bin`, SHELL: "/bin/bash" };
  const r = await installShortcut("/media/BAGS", { platform: "linux", home, env });
  assert.equal(r.pathAdded, false);
  await assert.rejects(fs.access(path.join(home, ".bashrc")));
});

test("windows install goes to WindowsApps (already on PATH)", async () => {
  const home = await tmp();
  const env = { LOCALAPPDATA: path.join(home, "AppData", "Local") };
  const r = await installShortcut("E:\\BAGS", { platform: "win32", home, env });
  assert.equal(r.file, path.join(home, "AppData", "Local", "Microsoft", "WindowsApps", "bags.cmd"));
  assert.equal(r.pathAdded, false);
});
