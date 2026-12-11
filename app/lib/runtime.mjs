import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import zlib from "node:zlib";
import crypto from "node:crypto";
import { pipeline } from "node:stream/promises";
import { Transform } from "node:stream";
import { bagsRoot, cacheRoot, detectTarget } from "./platform.mjs";

export class RuntimeMissingError extends Error {
  constructor(tool, target) {
    super(`Runtime for ${tool} on ${target} is missing. Run "sh setup.sh" (or setup.bat on Windows) on a computer with internet.`);
    this.name = "RuntimeMissingError";
  }
}

async function hashFile(p) {
  const h = crypto.createHash("sha256");
  await pipeline(fs.createReadStream(p), h);
  return h.digest("hex");
}

export async function readManifest(root = bagsRoot()) {
  try {
    return JSON.parse(await fsp.readFile(path.join(root, "runtime", "manifest.json"), "utf8"));
  } catch {
    return null;
  }
}

export async function ensureBinary(tool, { root = bagsRoot(), cache = cacheRoot(), target = detectTarget() } = {}) {
  const manifest = await readManifest(root);
  const entry = manifest?.files?.[`${tool}/${target}`];
  if (!entry || !Array.isArray(entry.files)) throw new RuntimeMissingError(tool, target);
  const dir = path.join(cache, "bin", `${tool}-${manifest[tool]?.version || "x"}-${target}`);
  await fsp.mkdir(dir, { recursive: true });
  for (const f of entry.files) {
    const dest = path.join(dir, ...f.name.split("/"));
    let ok = false;
    try { ok = (await hashFile(dest)) === f.sha256OfBinary; } catch { /* missing */ }
    if (ok) continue;
    const src = path.join(root, "runtime", ...f.packed.split("/"));
    if (!fs.existsSync(src)) throw new RuntimeMissingError(tool, target);
    await fsp.mkdir(path.dirname(dest), { recursive: true });
    const tmp = `${dest}.tmp-${crypto.randomBytes(3).toString("hex")}`;
    const h = crypto.createHash("sha256");
    const tap = new Transform({ transform(c, _e, cb) { h.update(c); cb(null, c); } });
    try {
      await pipeline(fs.createReadStream(src), zlib.createGunzip(), tap, fs.createWriteStream(tmp, { mode: 0o755 }));
      if (h.digest("hex") !== f.sha256OfBinary) throw new Error(`Packed ${tool} file ${f.packed} is damaged. Re-run setup.`);
      await fsp.chmod(tmp, 0o755);
      await fsp.rm(dest, { force: true });
      await fsp.rename(tmp, dest);
    } catch (e) {
      await fsp.rm(tmp, { force: true });
      throw e;
    }
  }
  return path.join(dir, entry.binaryName);
}

// Codex's official package keeps helper tools (rg, …) in codex-path/ next to bin/.
export function toolEnv(tool, bin, env) {
  if (tool !== "codex") return env;
  const extra = path.join(path.dirname(path.dirname(bin)), "codex-path");
  if (!fs.existsSync(extra)) return env;
  const key = Object.keys(env).find((k) => k.toUpperCase() === "PATH") || "PATH";
  return { ...env, [key]: env[key] ? `${extra}${path.delimiter}${env[key]}` : extra };
}
