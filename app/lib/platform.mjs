import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export class UnsupportedPlatformError extends Error {
  constructor(platform, arch) {
    super(`Unsupported computer: ${platform} ${arch}. Supported: Linux/macOS (x64, arm64) and Windows x64.`);
    this.name = "UnsupportedPlatformError";
  }
}

export const TARGET_LIST = ["linux-x64", "linux-arm64", "darwin-x64", "darwin-arm64", "win32-x64"];

export function detectTarget(platform = process.platform, arch = process.arch) {
  const t = `${platform}-${arch}`;
  if (!TARGET_LIST.includes(t)) throw new UnsupportedPlatformError(platform, arch);
  return t;
}

export function cacheRoot(env = process.env, platform = process.platform, home = os.homedir()) {
  if (env.BAGS_CACHE) return env.BAGS_CACHE;
  if (platform === "win32") {
    const base = env.LOCALAPPDATA || path.win32.join(home, "AppData", "Local");
    return path.win32.join(base, "bags-portable");
  }
  if (platform === "darwin") return path.posix.join(home, "Library", "Caches", "bags-portable");
  return path.posix.join(env.XDG_CACHE_HOME || path.posix.join(home, ".cache"), "bags-portable");
}

export function bagsRoot() {
  if (process.env.BAGS_ROOT) return path.resolve(process.env.BAGS_ROOT);
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
}

export function osLabel(platform = process.platform) {
  return { linux: "Linux", darwin: "macOS", win32: "Windows" }[platform] || platform;
}
