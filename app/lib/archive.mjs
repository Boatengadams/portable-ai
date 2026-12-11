// Minimal directory archive: gzip( entries* ), entry = u16 pathLen | path | u32 mode | u64 size | data
import fs from "node:fs/promises";
import path from "node:path";
import zlib from "node:zlib";
import { promisify } from "node:util";

const gzip = promisify(zlib.gzip);
const gunzip = promisify(zlib.gunzip);
const DIR_FLAG = 0o040000;
const MAX_FILE = 25 * 1024 * 1024;
const EXCLUDED_DIRS = new Set(["cache", "Cache", "logs", "log", "tmp", "statsig", "shell-snapshots"]);

export class UnsafeArchiveError extends Error {
  constructor(p) { super(`Unsafe path in archive: ${p}`); this.name = "UnsafeArchiveError"; }
}

export function DEFAULT_HOME_EXCLUDE(rel, isDir, size = 0) {
  if (isDir) return EXCLUDED_DIRS.has(rel.split("/").pop());
  return size > MAX_FILE;
}

function header(rel, mode, size) {
  const p = Buffer.from(rel, "utf8");
  const h = Buffer.alloc(2 + p.length + 4 + 8);
  h.writeUInt16BE(p.length, 0);
  p.copy(h, 2);
  h.writeUInt32BE(mode >>> 0, 2 + p.length);
  h.writeBigUInt64BE(BigInt(size), 6 + p.length);
  return h;
}

export async function packDir(dir, { exclude = () => false } = {}) {
  const parts = [];
  // CLIs sometimes create folders/files without owner read/write (e.g. Codex's .sandbox). The home is
  // private to the user anyway, so give the owner access back instead of failing.
  async function walk(abs, rel) {
    let entries;
    try { entries = await fs.readdir(abs, { withFileTypes: true }); } catch (e) {
      if (e.code !== "EACCES" && e.code !== "EPERM") throw e;
      await fs.chmod(abs, ((await fs.stat(abs)).mode & 0o777) | 0o700);
      entries = await fs.readdir(abs, { withFileTypes: true });
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const e of entries) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      const a = path.join(abs, e.name);
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) {
        if (exclude(r, true)) continue;
        const st = await fs.stat(a);
        parts.push(header(r, DIR_FLAG | (st.mode & 0o777) | 0o700, 0));
        await walk(a, r);
      } else if (e.isFile()) {
        const st = await fs.stat(a);
        if (exclude(r, false, st.size)) continue;
        if ((st.mode & 0o400) === 0) await fs.chmod(a, (st.mode & 0o777) | 0o600);
        const data = await fs.readFile(a);
        parts.push(header(r, (st.mode & 0o777) | 0o600, data.length), data);
      }
    }
  }
  await walk(dir, "");
  return gzip(Buffer.concat(parts));
}

function safeTarget(root, rel) {
  if (!rel || rel.includes("\\") || rel.startsWith("/") || /^[a-zA-Z]:/.test(rel) || rel.split("/").some((s) => s === ".." || s === "")) {
    throw new UnsafeArchiveError(rel);
  }
  const target = path.resolve(root, ...rel.split("/"));
  const base = path.resolve(root) + path.sep;
  if (!target.startsWith(base)) throw new UnsafeArchiveError(rel);
  return target;
}

export async function unpackDir(buf, dir) {
  const raw = await gunzip(buf);
  // Validate everything first so a bad archive writes nothing.
  const items = [];
  let off = 0;
  while (off < raw.length) {
    if (off + 2 > raw.length) throw new UnsafeArchiveError("<truncated>");
    const plen = raw.readUInt16BE(off);
    const rel = raw.subarray(off + 2, off + 2 + plen).toString("utf8");
    const mode = raw.readUInt32BE(off + 2 + plen);
    const size = Number(raw.readBigUInt64BE(off + 6 + plen));
    const start = off + 14 + plen;
    if (start + size > raw.length) throw new UnsafeArchiveError("<truncated>");
    items.push({ target: safeTarget(dir, rel), mode, data: raw.subarray(start, start + size) });
    off = start + size;
  }
  for (const it of items) {
    // Owner always keeps read/write(/enter) so older archives with locked folders still unpack and can be deleted.
    if (it.mode & DIR_FLAG) {
      await fs.mkdir(it.target, { recursive: true, mode: (it.mode & 0o777) | 0o700 });
      if (process.platform !== "win32") await fs.chmod(it.target, (it.mode & 0o777) | 0o700);
    } else {
      await fs.mkdir(path.dirname(it.target), { recursive: true });
      await fs.writeFile(it.target, it.data, { mode: (it.mode & 0o777) | 0o600 });
      if (process.platform !== "win32") await fs.chmod(it.target, (it.mode & 0o777) | 0o600);
    }
  }
}
