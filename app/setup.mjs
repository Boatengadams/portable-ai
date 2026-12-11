// One-time setup: download Node.js, Claude Code and Codex for every target and pack them onto the stick.
// Usage: node app/setup.mjs [--targets a,b] [--claude-version X] [--codex-version Y] [--update]
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import zlib from "node:zlib";
import { pipeline } from "node:stream/promises";
import { Transform } from "node:stream";
import { fileURLToPath } from "node:url";
import { bagsRoot, cacheRoot } from "./lib/platform.mjs";
import { TARGETS, NODE_VERSION, CLAUDE_BASE, CODEX_RELEASES_API, sources } from "./lib/targets.mjs";
import { atomicWrite, rmrf, exists } from "./lib/fsutil.mjs";
import { extractTarGz, extractZip } from "./lib/unpack.mjs";

export class ChecksumError extends Error {
  constructor(what) { super(`Checksum mismatch for ${what} — download corrupted or tampered. Try again.`); this.name = "ChecksumError"; }
}

export function sha256(buf) { return crypto.createHash("sha256").update(buf).digest("hex"); }

export function verifySha256(buf, hex, what = "file") {
  if (sha256(buf) !== String(hex).toLowerCase()) throw new ChecksumError(what);
}

export function parseShasums(text, fileName) {
  for (const line of text.split(/\r?\n/)) {
    const m = /^([0-9a-f]{64})\s+\*?(.+)$/.exec(line.trim());
    if (m && m[2] === fileName) return m[1];
  }
  return null;
}

const UA = { "User-Agent": "bags-portable-setup" };

async function fetchOk(url, opts = {}) {
  const res = await fetch(url, { redirect: "follow", headers: { ...UA, ...(opts.headers || {}) }, signal: opts.signal || AbortSignal.timeout(60_000) });
  if (!res.ok) throw new Error(`Download failed (${res.status}) for ${url}`);
  return res;
}

// Streams url → file, returning its sha256. Aborts if no data arrives for stallMs.
export async function download(url, file, label, { stallMs = 60_000 } = {}) {
  const ac = new AbortController();
  let timer;
  const arm = () => { clearTimeout(timer); timer = setTimeout(() => ac.abort(new Error(`Download stalled (no data for ${stallMs / 1000}s): ${url}`)), stallMs); };
  arm();
  try {
    return await downloadInner(url, file, label, ac.signal, arm);
  } catch (e) {
    await fsp.rm(file, { force: true });
    if (ac.signal.aborted) throw ac.signal.reason;
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

async function downloadInner(url, file, label, signal, arm) {
  const res = await fetchOk(url, { signal });
  const total = Number(res.headers.get("content-length")) || 0;
  const hash = crypto.createHash("sha256");
  let got = 0;
  let lastPct = -10;
  const meter = new Transform({
    transform(chunk, _e, cb) {
      arm();
      hash.update(chunk);
      got += chunk.length;
      const pct = total ? Math.floor((got / total) * 100) : 0;
      if (total && pct >= lastPct + 10) { lastPct = pct; process.stdout.write(`\r  ${label}: ${pct}% of ${(total / 1e6).toFixed(0)} MB   `); }
      cb(null, chunk);
    },
  });
  await pipeline(res.body, meter, fs.createWriteStream(file));
  process.stdout.write(`\r  ${label}: downloaded ${(got / 1e6).toFixed(0)} MB            \n`);
  return hash.digest("hex");
}

async function gzipTo(src, dest) {
  await fsp.mkdir(path.dirname(dest), { recursive: true });
  const tmp = `${dest}.tmp-${crypto.randomBytes(3).toString("hex")}`;
  const hash = crypto.createHash("sha256");
  const tap = new Transform({ transform(c, _e, cb) { hash.update(c); cb(null, c); } });
  await pipeline(fs.createReadStream(src), zlib.createGzip({ level: 6 }), tap, fs.createWriteStream(tmp));
  await fsp.rename(tmp, dest);
  return { sha256OfFile: hash.digest("hex"), size: (await fsp.stat(dest)).size };
}

async function fileHash(file) {
  const h = crypto.createHash("sha256");
  await pipeline(fs.createReadStream(file), h);
  return h.digest("hex");
}

// A packed entry is current only if it came from exactly this source (name includes version/format) and its files are intact.
async function upToDate(root, entry, source) {
  if (!entry || entry.source !== source) return false;
  for (const f of entry.files || [entry]) {
    try {
      const st = await fsp.stat(path.join(root, "runtime", f.packed));
      if (st.size !== f.size) return false;
    } catch { return false; }
  }
  return true;
}

function parseArgs(argv) {
  const a = { update: false };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === "--update") a.update = true;
    else if (k === "--targets") a.targets = argv[++i].split(",");
    else if (k === "--claude-version") a.claudeVersion = argv[++i];
    else if (k === "--codex-version") a.codexVersion = argv[++i];
    else if (k === "-h" || k === "--help") a.help = true;
    else throw new Error(`Unknown option ${k}`);
  }
  return a;
}

export async function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  if (args.help) {
    console.log("Usage: sh setup.sh [--targets linux-x64,win32-x64] [--claude-version X] [--codex-version Y] [--update]");
    return;
  }
  const root = bagsRoot();
  const runtime = path.join(root, "runtime");
  const manifestFile = path.join(runtime, "manifest.json");
  const old = (await exists(manifestFile)) ? JSON.parse(await fsp.readFile(manifestFile, "utf8")) : null;
  const targets = args.targets || TARGETS;
  for (const t of targets) if (!TARGETS.includes(t)) throw new Error(`Unknown target ${t}. Choose from ${TARGETS.join(", ")}`);

  const claudeVersion = args.claudeVersion || (!args.update && old?.claude?.version) ||
    (await (await fetchOk(`${CLAUDE_BASE}/stable`)).text()).trim();
  let codexRelease;
  if (args.codexVersion || (!args.update && old?.codex?.version)) {
    const v = args.codexVersion || old.codex.version;
    codexRelease = await (await fetchOk(`${CODEX_RELEASES_API}/tags/rust-v${v}`, { headers: { Accept: "application/vnd.github+json" } })).json();
  } else {
    codexRelease = await (await fetchOk(`${CODEX_RELEASES_API}/latest`, { headers: { Accept: "application/vnd.github+json" } })).json();
  }
  const codexVersion = codexRelease.tag_name.replace(/^rust-v/, "");
  if (!/^\d+\.\d+\.\d+/.test(claudeVersion)) throw new Error(`Unexpected Claude version "${claudeVersion}"`);

  console.log(`BAGS setup → ${runtime}`);
  console.log(`  Node ${NODE_VERSION} · Claude Code ${claudeVersion} · Codex ${codexVersion}`);
  console.log(`  Targets: ${targets.join(", ")}\n`);

  const manifest = {
    node: { version: NODE_VERSION },
    claude: { version: claudeVersion },
    codex: { version: codexVersion },
    files: { ...(old?.files || {}) },
  };
  const saveManifest = () => atomicWrite(manifestFile, Buffer.from(JSON.stringify(manifest, null, 2)));
  const dl = path.join(cacheRoot(), "setup-dl");
  await fsp.mkdir(dl, { recursive: true });
  await fsp.mkdir(path.join(runtime, "node"), { recursive: true });
  // start.sh reads this; write it now so targets finished so far are usable even if setup is interrupted.
  await fsp.writeFile(path.join(runtime, "node", "VERSION"), NODE_VERSION + "\n");

  const nodeShasums = await (await fetchOk(sources(targets[0], { claudeVersion, codexVersion }).node.shasumsUrl)).text();
  const claudeManifest = await (await fetchOk(`${CLAUDE_BASE}/${claudeVersion}/manifest.json`)).json();

  for (const target of targets) {
    const s = sources(target, { claudeVersion, codexVersion });
    console.log(`[${target}]`);

    // --- Node ---
    const nodeKey = `node/${target}`;
    if (await upToDate(root, manifest.files[nodeKey], s.node.archiveName)) {
      console.log("  node: up to date");
    } else {
      const expected = parseShasums(nodeShasums, s.node.archiveName);
      if (!expected) throw new Error(`No checksum published for ${s.node.archiveName}`);
      const tmp = path.join(dl, s.node.archiveName);
      const got = await download(s.node.url, tmp, "node");
      if (got !== expected) throw new ChecksumError(s.node.archiveName);
      const packed = `node/${s.node.storedName}`;
      await fsp.copyFile(tmp, path.join(runtime, packed));
      await fsp.rm(tmp, { force: true });
      manifest.files[nodeKey] = { source: s.node.archiveName, packed, size: (await fsp.stat(path.join(runtime, packed))).size, sha256OfFile: expected };
      await saveManifest();
    }

    // --- Claude Code ---
    const claudeKey = `claude/${target}`;
    if (await upToDate(root, manifest.files[claudeKey], s.claude.url)) {
      console.log("  claude: up to date");
    } else {
      const expected = claudeManifest.platforms?.[s.claude.platformKey]?.checksum;
      if (!expected) throw new Error(`Claude ${claudeVersion} has no build for ${target}`);
      const tmp = path.join(dl, `claude-${target}`);
      const got = await download(s.claude.url, tmp, "claude");
      if (got !== expected) throw new ChecksumError(`claude ${target}`);
      const packed = `claude/${target}/${s.claude.binaryName}.gz`;
      const g = await gzipTo(tmp, path.join(runtime, packed));
      await fsp.rm(tmp, { force: true });
      manifest.files[claudeKey] = { source: s.claude.url, binaryName: s.claude.binaryName, files: [{ name: s.claude.binaryName, packed, sha256OfBinary: expected, ...g }] };
      await saveManifest();
    }

    // --- Codex ---
    const codexKey = `codex/${target}`;
    if (await upToDate(root, manifest.files[codexKey], `${s.codex.tag}/${s.codex.assetName}`)) {
      console.log("  codex: up to date");
    } else {
      const asset = codexRelease.assets.find((a) => a.name === s.codex.assetName);
      if (!asset) throw new Error(`Codex ${codexVersion} has no asset ${s.codex.assetName}`);
      const expected = String(asset.digest || "").replace(/^sha256:/, "");
      if (!/^[0-9a-f]{64}$/.test(expected)) throw new Error(`Codex asset ${asset.name} has no published sha256`);
      const tmp = path.join(dl, asset.name);
      const got = await download(asset.browser_download_url, tmp, "codex");
      if (got !== expected) throw new ChecksumError(asset.name);
      const xdir = path.join(dl, `codex-x-${target}`);
      await rmrf(xdir);
      await fsp.mkdir(xdir, { recursive: true });
      const buf = await fsp.readFile(tmp);
      const names = asset.name.endsWith(".zip") ? await extractZip(buf, xdir) : await extractTarGz(buf, xdir);
      if (!names.includes(s.codex.binaryInArchive)) throw new Error(`${asset.name} does not contain ${s.codex.binaryInArchive} (has: ${names.join(", ")})`);
      const old = (manifest.files[codexKey]?.files || []).map((f) => f.packed);
      const files = [];
      for (const n of names) {
        const name = n === s.codex.binaryInArchive ? s.codex.binaryName : n;
        const packed = `codex/${target}/${name}.gz`;
        const src = path.join(xdir, ...n.split("/"));
        const sha256OfBinary = await fileHash(src);
        files.push({ name, packed, sha256OfBinary, ...(await gzipTo(src, path.join(runtime, packed))) });
      }
      for (const p of old) if (!files.some((f) => f.packed === p)) await fsp.rm(path.join(runtime, p), { force: true });
      await rmrf(xdir);
      await fsp.rm(tmp, { force: true });
      manifest.files[codexKey] = { source: `${s.codex.tag}/${s.codex.assetName}`, binaryName: s.codex.binaryName, files };
      await saveManifest();
    }
  }
  await fsp.writeFile(path.join(runtime, "node", "VERSION"), NODE_VERSION + "\n");
  await saveManifest();
  console.log("\nSetup complete. Start with:  sh start.sh   (Windows: start.bat)");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(`\nSetup failed: ${e.message}`);
    process.exit(1);
  });
}
