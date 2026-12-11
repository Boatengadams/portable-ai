import { test } from "node:test";
import assert from "node:assert/strict";
import {
  encryptWithPassword, decryptWithPassword, encryptWithKey, decryptWithKey, randomKey,
  WrongPasswordError, CorruptFileError, setKdfCostForTests,
} from "../lib/crypto.mjs";

setKdfCostForTests(2 ** 10);
const plain = Buffer.from("secret token ɛkɔm");

test("password round-trip and header", async () => {
  const blob = await encryptWithPassword(plain, "pw12345678");
  assert.equal(blob.subarray(0, 4).toString(), "BAGS");
  assert.equal(blob[4], 1);
  assert.equal(blob[5], 1);
  assert.deepEqual(await decryptWithPassword(blob, "pw12345678"), plain);
});

test("wrong password", async () => {
  const blob = await encryptWithPassword(plain, "right-pass");
  await assert.rejects(decryptWithPassword(blob, "wrong-pass"), WrongPasswordError);
});

test("key round-trip, wrong key", () => {
  const k = randomKey();
  assert.equal(k.length, 32);
  const blob = encryptWithKey(plain, k);
  assert.deepEqual(decryptWithKey(blob, k), plain);
  assert.throws(() => decryptWithKey(blob, randomKey()), WrongPasswordError);
});

test("tampering detected", () => {
  const k = randomKey();
  const blob = encryptWithKey(plain, k);
  blob[blob.length - 1] ^= 1;
  assert.throws(() => decryptWithKey(blob, k), WrongPasswordError);
});

test("corrupt input", async () => {
  await assert.rejects(decryptWithPassword(Buffer.from("nope"), "x"), CorruptFileError);
  const blob = encryptWithKey(plain, randomKey());
  assert.throws(() => decryptWithKey(blob.subarray(0, 20), randomKey()), CorruptFileError);
});

test("encryption is randomized", async () => {
  const a = await encryptWithPassword(plain, "p");
  const b = await encryptWithPassword(plain, "p");
  assert.notDeepEqual(a, b);
});
