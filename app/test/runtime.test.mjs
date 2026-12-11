import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import crypto from "node:crypto";
import { ensureBinary, RuntimeMissingError } from "../lib/runtime.mjs";

const sha = (b) => crypto.createHash("sha256").update(b).digest("hex");

async function fixtureRoot(parentName = "stick") {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), "bags-rt-"));
  const root = path.join(base, parentName);
  const body = Buffer.from("#!/bin/sh\necho fake-claude\n");
  await fs.mkdir(path.join(root, "runtime/claude/linux-x64"), { recursive: true });
  const gz = zlib.gzipSync(body);
  await fs.writeFile(path.join(root, "runtime/claude/linux-x64/claude.gz"), gz);
  await fs.writeFile(path.join(root, "runtime/manifest.json"), JSON.stringify({
    claude: { version: "9.9.9" },
    files: { "claude/linux-x64": { binaryName: "claude", files: [{ name: "claude", packed: "claude/linux-x64/claude.gz", size: gz.length, sha256OfFile: sha(gz), sha256OfBinary: sha(body) }] } },
  }));
  return { root, cache: path.join(base, "cache dir"), body };
}

test("extracts once, executable, re-extracts when corrupted", async () => {
  const { root, cache, body } = await fixtureRoot("stick dir");
  const p = await ensureBinary("claude", { root, cache, target: "linux-x64" });
  assert.deepEqual(await fs.readFile(p), body);
  if (process.platform !== "win32") assert.equal((await fs.stat(p)).mode & 0o777, 0o755);
  const m1 = (await fs.stat(p)).mtimeMs;
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(await ensureBinary("claude", { root, cache, target: "linux-x64" }), p);
  assert.equal((await fs.stat(p)).mtimeMs, m1);
  await fs.writeFile(p, "tampered");
  await ensureBinary("claude", { root, cache, target: "linux-x64" });
  assert.deepEqual(await fs.readFile(p), body);
});

test("missing manifest or target gives setup hint", async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), "bags-rt-"));
  await assert.rejects(ensureBinary("codex", { root: base, cache: base, target: "linux-x64" }),
    (e) => e instanceof RuntimeMissingError && e.message.includes("sh setup.sh"));
  const { root, cache } = await fixtureRoot();
  await assert.rejects(ensureBinary("claude", { root, cache, target: "darwin-arm64" }),
    (e) => e instanceof RuntimeMissingError && e.message.includes("darwin-arm64"));
});

test("packed file deleted from stick", async () => {
  const { root, cache } = await fixtureRoot();
  await fs.rm(path.join(root, "runtime/claude/linux-x64/claude.gz"));
  await assert.rejects(ensureBinary("claude", { root, cache, target: "linux-x64" }), RuntimeMissingError);
});
