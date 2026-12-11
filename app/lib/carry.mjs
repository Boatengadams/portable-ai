// Move a solo conversation from one login's session home to another's, so it can be resumed there.
import fs from "node:fs/promises";
import path from "node:path";

// Claude stores each project's conversations in projects/<cwd with every non-alphanumeric char replaced by "-">.
export function claudeProjectName(cwd) {
  return String(cwd).replace(/[^a-zA-Z0-9]/g, "-");
}

const cwdNeedle = (cwd) => `"cwd":${JSON.stringify(String(cwd))}`;

async function readHead(file, bytes = 4096) {
  const fh = await fs.open(file, "r");
  try {
    const buf = Buffer.alloc(bytes);
    const { bytesRead } = await fh.read(buf, 0, bytes, 0);
    return buf.subarray(0, bytesRead).toString("utf8");
  } finally { await fh.close(); }
}

async function walk(dir) {
  const out = [];
  let entries;
  try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...(await walk(p)));
    else if (e.isFile()) out.push(p);
  }
  return out;
}

async function bundleOf(home, files) {
  return { files: await Promise.all(files.map(async (f) => ({ rel: path.relative(home, f).split(path.sep).join("/"), data: await fs.readFile(f), mtimeMs: (await fs.stat(f)).mtimeMs }))) };
}

export async function exportConversation(tool, fromHome, cwd) {
  if (tool === "claude") {
    const projects = path.join(fromHome, "projects");
    let dir = path.join(projects, claudeProjectName(cwd));
    let files = (await walk(dir)).filter((f) => f.endsWith(".jsonl"));
    if (!files.length) {
      dir = null;
      let names = [];
      try { names = await fs.readdir(projects); } catch { /* none */ }
      for (const n of names) {
        const cand = (await walk(path.join(projects, n))).filter((f) => f.endsWith(".jsonl"));
        for (const f of cand) {
          if ((await fs.readFile(f, "utf8")).includes(cwdNeedle(cwd))) { dir = path.join(projects, n); break; }
        }
        if (dir) break;
      }
      if (!dir) return null;
      files = await walk(dir);
    } else {
      files = await walk(dir);
    }
    return bundleOf(fromHome, files);
  }
  // codex: newest rollout whose header records this working folder
  const rollouts = (await walk(path.join(fromHome, "sessions"))).filter((f) => /rollout-.*\.jsonl$/.test(path.basename(f)));
  const matching = [];
  for (const f of rollouts) {
    if ((await readHead(f)).includes(cwdNeedle(cwd))) matching.push({ f, m: (await fs.stat(f)).mtimeMs });
  }
  if (!matching.length) return null;
  matching.sort((a, b) => b.m - a.m);
  return bundleOf(fromHome, [matching[0].f]);
}

export async function importConversation(toHome, bundle) {
  const root = path.resolve(toHome) + path.sep;
  for (const { rel } of bundle.files) {
    const t = path.resolve(toHome, ...rel.split("/"));
    if (!t.startsWith(root) || rel.split("/").includes("..")) throw new Error(`Unsafe path in conversation: ${rel}`);
  }
  for (const { rel, data, mtimeMs } of bundle.files) {
    const t = path.resolve(toHome, ...rel.split("/"));
    await fs.mkdir(path.dirname(t), { recursive: true });
    await fs.writeFile(t, data, { mode: 0o600 });
    // keep original times so "continue the most recent conversation" still picks the right one
    if (mtimeMs) await fs.utimes(t, new Date(mtimeMs), new Date(mtimeMs)).catch(() => {});
  }
}

export function resumeArgs(tool) {
  return tool === "claude" ? ["--continue"] : ["resume", "--last"];
}
