import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { extractTarGz, extractZip } from "../lib/unpack.mjs";

const tmp = () => fs.mkdtemp(path.join(os.tmpdir(), "bags-unp-"));

async function fixture() {
  const src = await tmp();
  await fs.writeFile(path.join(src, "codex-x"), "#!/bin/sh\necho hi\n");
  await fs.chmod(path.join(src, "codex-x"), 0o755);
  await fs.mkdir(path.join(src, "sub"));
  await fs.writeFile(path.join(src, "sub", "helper.exe"), Buffer.alloc(70000, 7));
  return src;
}

test("extractTarGz", { skip: process.platform === "win32" }, async () => {
  const src = await fixture();
  const out = await tmp();
  const tgz = path.join(out, "a.tar.gz");
  execFileSync("tar", ["-czf", tgz, "-C", src, "codex-x", "sub"]);
  const dst = await tmp();
  const files = await extractTarGz(await fs.readFile(tgz), dst);
  assert.deepEqual(files.sort(), ["codex-x", "sub/helper.exe"]);
  assert.equal(await fs.readFile(path.join(dst, "codex-x"), "utf8"), "#!/bin/sh\necho hi\n");
  assert.equal((await fs.readFile(path.join(dst, "sub/helper.exe"))).length, 70000);
});

test("extractZip", { skip: process.platform === "win32" }, async () => {
  const src = await fixture();
  const out = await tmp();
  const zip = path.join(out, "a.zip");
  execFileSync("zip", ["-qr", zip, "codex-x", "sub"], { cwd: src });
  const dst = await tmp();
  const files = await extractZip(await fs.readFile(zip), dst);
  assert.deepEqual(files.sort(), ["codex-x", "sub/helper.exe"]);
  assert.deepEqual(await fs.readFile(path.join(dst, "sub/helper.exe")), Buffer.alloc(70000, 7));
});

test("zip path traversal rejected", { skip: process.platform === "win32" }, async () => {
  const src = await tmp();
  await fs.mkdir(path.join(src, "d"));
  await fs.writeFile(path.join(src, "evil"), "x");
  const zip = path.join(src, "e.zip");
  execFileSync("zip", ["-q", zip, "../evil"], { cwd: path.join(src, "d") });
  await assert.rejects(extractZip(await fs.readFile(zip), await tmp()), /Unsafe/);
});
