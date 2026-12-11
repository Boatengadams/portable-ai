import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { packDir, unpackDir, UnsafeArchiveError, DEFAULT_HOME_EXCLUDE } from "../lib/archive.mjs";
import { atomicWrite } from "../lib/fsutil.mjs";

const tmp = () => fs.mkdtemp(path.join(os.tmpdir(), "bags-arc-"));

test("round-trip tree with spaces, utf8, empty dir, modes", async () => {
  const src = await tmp();
  await fs.mkdir(path.join(src, "a/b"), { recursive: true });
  await fs.mkdir(path.join(src, "empty"));
  await fs.writeFile(path.join(src, "my file.json"), "{\"x\":1}");
  await fs.writeFile(path.join(src, "ɛkɔm.txt"), "hi");
  await fs.writeFile(path.join(src, "a/b/auth.json"), "token");
  await fs.chmod(path.join(src, "a/b/auth.json"), 0o600);
  const buf = await packDir(src);
  const dst = await tmp();
  await unpackDir(buf, dst);
  assert.equal(await fs.readFile(path.join(dst, "my file.json"), "utf8"), "{\"x\":1}");
  assert.equal(await fs.readFile(path.join(dst, "ɛkɔm.txt"), "utf8"), "hi");
  assert.equal(await fs.readFile(path.join(dst, "a/b/auth.json"), "utf8"), "token");
  assert.ok((await fs.stat(path.join(dst, "empty"))).isDirectory());
  if (process.platform !== "win32") {
    assert.equal((await fs.stat(path.join(dst, "a/b/auth.json"))).mode & 0o777, 0o600);
  }
});

test("exclude drops cache dirs", async () => {
  const src = await tmp();
  await fs.mkdir(path.join(src, "cache"));
  await fs.writeFile(path.join(src, "cache/x"), "big");
  await fs.writeFile(path.join(src, "keep"), "k");
  const dst = await tmp();
  await unpackDir(await packDir(src, { exclude: DEFAULT_HOME_EXCLUDE }), dst);
  assert.deepEqual((await fs.readdir(dst)).sort(), ["keep"]);
});

function entry(rel, data) {
  const p = Buffer.from(rel);
  const h = Buffer.alloc(2 + p.length + 4 + 8);
  h.writeUInt16BE(p.length, 0); p.copy(h, 2); h.writeUInt32BE(0o100644, 2 + p.length);
  h.writeBigUInt64BE(BigInt(data.length), 6 + p.length);
  return Buffer.concat([h, data]);
}

test("unsafe paths rejected", async () => {
  const outer = await tmp();
  const dst = path.join(outer, "inner");
  await fs.mkdir(dst);
  for (const bad of ["../evil", "/abs", "C:/x", "a/../../evil"]) {
    const buf = zlib.gzipSync(entry(bad, Buffer.from("x")));
    await assert.rejects(unpackDir(buf, dst), UnsafeArchiveError, bad);
  }
  assert.deepEqual(await fs.readdir(outer), ["inner"]);
});

test("atomicWrite replaces without leftovers", async () => {
  const d = await tmp();
  const f = path.join(d, "v.enc");
  await atomicWrite(f, Buffer.from("one"));
  await atomicWrite(f, Buffer.from("two"));
  assert.equal(await fs.readFile(f, "utf8"), "two");
  assert.deepEqual(await fs.readdir(d), ["v.enc"]);
});

test("restrictive folder/file permissions (e.g. Codex .sandbox) survive pack → unpack → delete", { skip: process.platform === "win32" }, async () => {
  const { rmrf } = await import("../lib/fsutil.mjs");
  for (const [dmode, fmode] of [[0o500, 0o600], [0o700, 0o200], [0o555, 0o444], [0o000, 0o000]]) {
    const src = await tmp();
    const sb = path.join(src, ".sandbox");
    await fs.mkdir(sb);
    await fs.writeFile(path.join(sb, "deny_read_acl_state.json"), "{\"x\":1}");
    await fs.chmod(path.join(sb, "deny_read_acl_state.json"), fmode);
    await fs.chmod(sb, dmode);
    const buf = await packDir(src);
    const dst = path.join(await tmp(), "home");
    await unpackDir(buf, dst);
    assert.equal(await fs.readFile(path.join(dst, ".sandbox", "deny_read_acl_state.json"), "utf8"), "{\"x\":1}", `${dmode.toString(8)}/${fmode.toString(8)}`);
    await rmrf(src);
    await assert.rejects(fs.access(src));
    // a home unpacked from an OLD archive that still carries a read-only folder must also be deletable
    await fs.chmod(path.join(dst, ".sandbox"), 0o500);
    await rmrf(dst);
    await assert.rejects(fs.access(dst));
  }
});
