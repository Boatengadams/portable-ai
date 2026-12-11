import { test } from "node:test";
import assert from "node:assert/strict";
import { readMachineId, getDeviceInfo } from "../lib/device.mjs";

test("macOS ioreg parsing", () => {
  const fake = () => '  | "IOPlatformSerialNumber" = "X"\n  | "IOPlatformUUID" = "ABCD-1234"\n';
  assert.equal(readMachineId("darwin", fake), "ABCD-1234");
});

test("Windows reg parsing", () => {
  const fake = () => "\r\nHKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Cryptography\r\n    MachineGuid    REG_SZ    1111-2222\r\n";
  assert.equal(readMachineId("win32", fake), "1111-2222");
});

test("failing command returns null", () => {
  assert.equal(readMachineId("darwin", () => { throw new Error("no ioreg"); }), null);
});

test("device id stable and hex", () => {
  const a = getDeviceInfo();
  assert.match(a.id, /^[0-9a-f]{16}$/);
  assert.equal(getDeviceInfo().id, a.id);
  assert.ok(a.hostname && a.os && a.arch);
});
