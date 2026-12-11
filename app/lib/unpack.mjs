// Tiny tar.gz and zip extractors (no system tools needed). Used only by setup.
import fs from "node:fs/promises";
import path from "node:path";
import zlib from "node:zlib";
import { UnsafeArchiveError } from "./archive.mjs";

function safeJoin(root, rel) {
  rel = rel.replace(/\\/g, "/").replace(/^\.\//, "");
  if (!rel || rel.startsWith("/") || /^[a-zA-Z]:/.test(rel) || rel.split("/").includes("..")) throw new UnsafeArchiveError(rel);
  const t = path.resolve(root, ...rel.split("/").filter(Boolean));
  if (!t.startsWith(path.resolve(root) + path.sep)) throw new UnsafeArchiveError(rel);
  return { t, rel: rel.replace(/\/+$/, "") };
}

const cstr = (b) => { const i = b.indexOf(0); return b.subarray(0, i < 0 ? b.length : i).toString("utf8"); };

export async function extractTarGz(buf, dir) {
  const raw = zlib.gunzipSync(buf);
  const out = [];
  const links = [];
  let off = 0;
  let longName = null;
  let longLink = null;
  while (off + 512 <= raw.length) {
    const h = raw.subarray(off, off + 512);
    if (h.every((x) => x === 0)) break;
    let name = cstr(h.subarray(0, 100));
    const prefix = cstr(h.subarray(345, 500));
    if (prefix && h.subarray(257, 262).toString() === "ustar") name = `${prefix}/${name}`;
    const size = parseInt(cstr(h.subarray(124, 136)).trim() || "0", 8);
    const mode = parseInt(cstr(h.subarray(100, 108)).trim() || "644", 8);
    const type = String.fromCharCode(h[156] || 48);
    const data = raw.subarray(off + 512, off + 512 + size);
    off += 512 + Math.ceil(size / 512) * 512;
    if (type === "L") { longName = cstr(data); continue; }
    if (type === "K") { longLink = cstr(data); continue; }
    if (type === "x" || type === "g") continue; // pax headers
    if (longName) { name = longName; longName = null; }
    if (type === "5") { await fs.mkdir(safeJoin(dir, name).t, { recursive: true }); continue; }
    if (type === "2" || type === "1") {
      // exFAT can't hold links: materialise them as copies after all files exist.
      const target = longLink || cstr(h.subarray(157, 257));
      longLink = null;
      const { t, rel } = safeJoin(dir, name);
      const from = type === "2" ? path.posix.join(path.posix.dirname(rel), target) : target;
      links.push({ t, rel, from: safeJoin(dir, from).t });
      continue;
    }
    if (type !== "0" && type !== "\0") continue; // skip devices etc.
    const { t, rel } = safeJoin(dir, name);
    await fs.mkdir(path.dirname(t), { recursive: true });
    await fs.writeFile(t, data, { mode: mode & 0o777 });
    out.push(rel);
  }
  for (let pass = 0; pass < 5 && links.length; pass++) {
    for (let i = links.length - 1; i >= 0; i--) {
      const l = links[i];
      try {
        const st = await fs.stat(l.from);
        if (st.isDirectory()) { links.splice(i, 1); continue; } // directory links are not needed by the CLIs
        await fs.mkdir(path.dirname(l.t), { recursive: true });
        await fs.copyFile(l.from, l.t);
        await fs.chmod(l.t, st.mode & 0o777);
        out.push(l.rel);
        links.splice(i, 1);
      } catch { /* target may be another link; retry next pass */ }
    }
  }
  return out;
}

export async function extractZip(buf, dir) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error("Not a zip file");
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const entries = [];
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error("Bad zip central directory");
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const nlen = buf.readUInt16LE(p + 28);
    const elen = buf.readUInt16LE(p + 30);
    const clen = buf.readUInt16LE(p + 32);
    const extAttr = buf.readUInt32LE(p + 38);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nlen).toString("utf8");
    p += 46 + nlen + elen + clen;
    entries.push({ name, method, csize, local, mode: (extAttr >>> 16) & 0o777 });
  }
  // validate first
  for (const e of entries) e.dest = safeJoin(dir, e.name);
  const out = [];
  for (const e of entries) {
    if (e.name.endsWith("/")) { await fs.mkdir(e.dest.t, { recursive: true }); continue; }
    const lnlen = buf.readUInt16LE(e.local + 26);
    const lelen = buf.readUInt16LE(e.local + 28);
    const start = e.local + 30 + lnlen + lelen;
    const comp = buf.subarray(start, start + e.csize);
    let data;
    if (e.method === 0) data = comp;
    else if (e.method === 8) data = zlib.inflateRawSync(comp);
    else throw new Error(`Unsupported zip compression ${e.method} for ${e.name}`);
    await fs.mkdir(path.dirname(e.dest.t), { recursive: true });
    await fs.writeFile(e.dest.t, data, { mode: e.mode || 0o755 });
    out.push(e.dest.rel);
  }
  return out;
}
