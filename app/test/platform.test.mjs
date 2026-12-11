import { test } from "node:test";
import assert from "node:assert/strict";
import { detectTarget, cacheRoot, UnsupportedPlatformError } from "../lib/platform.mjs";

test("detectTarget maps supported platforms", () => {
  assert.equal(detectTarget("linux", "x64"), "linux-x64");
  assert.equal(detectTarget("linux", "arm64"), "linux-arm64");
  assert.equal(detectTarget("darwin", "arm64"), "darwin-arm64");
  assert.equal(detectTarget("darwin", "x64"), "darwin-x64");
  assert.equal(detectTarget("win32", "x64"), "win32-x64");
});

test("detectTarget rejects unsupported", () => {
  assert.throws(() => detectTarget("win32", "arm64"), UnsupportedPlatformError);
  assert.throws(() => detectTarget("freebsd", "x64"), (e) => e instanceof UnsupportedPlatformError && /freebsd/.test(e.message));
});

test("cacheRoot per OS", () => {
  assert.equal(cacheRoot({ XDG_CACHE_HOME: "/x" }, "linux", "/h"), "/x/bags-portable");
  assert.equal(cacheRoot({}, "linux", "/h"), "/h/.cache/bags-portable");
  assert.equal(cacheRoot({}, "darwin", "/h"), "/h/Library/Caches/bags-portable");
  const w = cacheRoot({ LOCALAPPDATA: "C:\\L" }, "win32", "C:\\U");
  assert.ok(w.startsWith("C:\\L") && w.endsWith("bags-portable"), w);
  assert.equal(cacheRoot({ BAGS_CACHE: "/o" }, "linux", "/h"), "/o");
});
