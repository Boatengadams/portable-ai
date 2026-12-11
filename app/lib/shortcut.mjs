// The one-word `bags` command: a tiny script installed on a computer (with the user's OK) that finds the
// BAGS USB stick wherever it is mounted / whatever drive letter it got, and starts it in the current folder.
import fs from "node:fs/promises";
import path from "node:path";

const RC_START = "# >>> bags-portable PATH >>>";
const RC_END = "# <<< bags-portable PATH <<<";
const RC_BLOCK = `${RC_START}\nexport PATH="$HOME/.local/bin:$PATH"\n${RC_END}\n`;

const shq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

export function posixShim(knownRoot) {
  return `#!/bin/sh
# bags — starts BAGS Portable AI from the USB stick, wherever it is mounted. Installed by the BAGS launcher.
KNOWN=${shq(knownRoot)}
U=\${USER:-$(id -un 2>/dev/null)}
SEARCH=\${BAGS_SEARCH:-"/run/media/$U/*/BAGS /media/$U/*/BAGS /media/*/BAGS /mnt/*/BAGS /Volumes/*/BAGS"}
for d in "$KNOWN" $SEARCH; do
  if [ -f "$d/app/main.mjs" ] && [ -f "$d/start.sh" ]; then exec sh "$d/start.sh" "$@"; fi
done
echo "Plug in the BAGS USB stick first (couldn't find a BAGS folder on any drive)." >&2
exit 1
`;
}

export function windowsShim(knownRoot) {
  const k = String(knownRoot).replace(/[\\/]+$/, "");
  return [
    "@echo off",
    "rem bags — starts BAGS Portable AI from the USB stick on any drive letter. Installed by the BAGS launcher.",
    "setlocal EnableExtensions DisableDelayedExpansion",
    `if exist "${k}\\start.bat" if exist "${k}\\app\\main.mjs" (`,
    `  endlocal & call "${k}\\start.bat" %* & exit /b`,
    ")",
    "for %%D in (D E F G H I J K L M N O P Q R S T U V W X Y Z) do (",
    '  if exist "%%D:\\BAGS\\start.bat" if exist "%%D:\\BAGS\\app\\main.mjs" (',
    '    endlocal & call "%%D:\\BAGS\\start.bat" %* & exit /b',
    "  )",
    ")",
    "echo Plug in the BAGS USB stick first (couldn't find a BAGS folder on any drive).",
    "exit /b 1",
    "",
  ].join("\r\n");
}

function where({ platform = process.platform, home, env = process.env }) {
  if (platform === "win32") {
    const base = env.LOCALAPPDATA || path.join(home, "AppData", "Local");
    return { dir: path.join(base, "Microsoft", "WindowsApps"), file: path.join(base, "Microsoft", "WindowsApps", "bags.cmd") };
  }
  const dir = path.join(home, ".local", "bin");
  return { dir, file: path.join(dir, "bags") };
}

function rcFileFor(platform, home, env) {
  const sh = path.basename(env.SHELL || (platform === "darwin" ? "zsh" : "bash"));
  if (sh === "zsh") return path.join(home, ".zshrc");
  if (sh === "bash") return path.join(home, ".bashrc");
  return path.join(home, ".profile");
}

export async function shortcutStatus(opts) {
  const { file } = where(opts);
  try { await fs.access(file); return { installed: true, file }; } catch { return { installed: false, file }; }
}

export async function installShortcut(stickRoot, { platform = process.platform, home, env = process.env } = {}) {
  const { dir, file } = where({ platform, home, env });
  await fs.mkdir(dir, { recursive: true });
  if (platform === "win32") {
    await fs.writeFile(file, windowsShim(stickRoot));
    return { file, pathAdded: false };
  }
  await fs.writeFile(file, posixShim(stickRoot), { mode: 0o755 });
  await fs.chmod(file, 0o755);
  const onPath = String(env.PATH || "").split(":").some((p) => path.resolve(p) === path.resolve(dir));
  if (onPath) return { file, pathAdded: false };
  const rc = rcFileFor(platform, home, env);
  let text = "";
  try { text = await fs.readFile(rc, "utf8"); } catch { /* new file */ }
  if (!text.includes(RC_START)) await fs.writeFile(rc, `${text}${text && !text.endsWith("\n") ? "\n" : ""}${RC_BLOCK}`);
  return { file, pathAdded: true, rcFile: rc };
}

export async function removeShortcut({ platform = process.platform, home, env = process.env } = {}) {
  const { file } = where({ platform, home, env });
  await fs.rm(file, { force: true });
  if (platform === "win32") return;
  for (const name of [".zshrc", ".bashrc", ".profile"]) {
    const rc = path.join(home, name);
    let text;
    try { text = await fs.readFile(rc, "utf8"); } catch { continue; }
    const a = text.indexOf(RC_START);
    if (a < 0) continue;
    const b = text.indexOf(RC_END, a);
    if (b < 0) continue;
    await fs.writeFile(rc, text.slice(0, a) + text.slice(b + RC_END.length).replace(/^\n/, ""));
  }
}
