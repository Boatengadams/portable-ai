import { test } from "node:test";
import assert from "node:assert/strict";
import { TARGETS, NODE_VERSION, sources } from "../lib/targets.mjs";
import { verifySha256, parseShasums, ChecksumError } from "../setup.mjs";
import crypto from "node:crypto";

const V = { claudeVersion: "2.1.332", codexVersion: "0.176.0" };

test("windows sources", () => {
  const s = sources("win32-x64", V);
  assert.equal(s.codex.assetName, "codex-package-x86_64-pc-windows-msvc.tar.gz");
  assert.equal(s.codex.binaryName, "bin/codex.exe");
  assert.ok(s.claude.url.endsWith("/2.1.332/win32-x64/claude.exe"));
  assert.equal(s.claude.binaryName, "claude.exe");
  assert.ok(s.node.url.endsWith(`node-v${NODE_VERSION}-win-x64.zip`));
  assert.equal(NODE_VERSION, "24.22.2");
});

test("every target defined", () => {
  assert.equal(TARGETS.length, 5);
  for (const t of TARGETS) {
    const s = sources(t, V);
    for (const v of [s.node.url, s.node.archiveName, s.node.shasumsUrl, s.claude.url, s.claude.manifestUrl, s.claude.platformKey, s.claude.binaryName, s.codex.assetName, s.codex.binaryInArchive, s.codex.binaryName]) {
      assert.ok(v, `${t} missing field`);
    }
  }
  assert.equal(sources("linux-arm64", V).codex.binaryInArchive, "bin/codex");
  assert.equal(sources("darwin-x64", V).node.archiveName, `node-v${NODE_VERSION}-darwin-x64.tar.gz`);
});

test("checksum helpers", () => {
  const buf = Buffer.from("abc");
  const hex = crypto.createHash("sha256").update(buf).digest("hex");
  verifySha256(buf, hex);
  assert.throws(() => verifySha256(buf, "00".repeat(32)), ChecksumError);
  const txt = `${"a".repeat(64)}  node-v1-linux-x64.tar.gz\n${"b".repeat(64)}  node-v1-win-x64.zip\n`;
  assert.equal(parseShasums(txt, "node-v1-win-x64.zip"), "b".repeat(64));
  assert.equal(parseShasums(txt, "missing"), null);
});
