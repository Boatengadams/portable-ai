import fs from "node:fs";
import os from "node:os";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";

const run = (cmd, args) => execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 5000 });

export function readMachineId(platform = process.platform, exec = run) {
  try {
    if (platform === "linux") {
      for (const f of ["/etc/machine-id", "/var/lib/dbus/machine-id"]) {
        try {
          const v = fs.readFileSync(f, "utf8").trim();
          if (v) return v;
        } catch { /* try next */ }
      }
      return null;
    }
    if (platform === "darwin") {
      const m = /"IOPlatformUUID"\s*=\s*"([^"]+)"/.exec(exec("ioreg", ["-rd1", "-c", "IOPlatformExpertDevice"]));
      return m ? m[1] : null;
    }
    if (platform === "win32") {
      const m = /MachineGuid\s+REG_SZ\s+(\S+)/.exec(exec("reg", ["query", "HKLM\\SOFTWARE\\Microsoft\\Cryptography", "/v", "MachineGuid"]));
      return m ? m[1] : null;
    }
  } catch {
    return null;
  }
  return null;
}

function firstMac() {
  for (const list of Object.values(os.networkInterfaces())) {
    for (const i of list || []) if (!i.internal && i.mac && i.mac !== "00:00:00:00:00:00") return i.mac;
  }
  return "";
}

let cached;
export function getDeviceInfo() {
  if (cached) return cached;
  const hostname = os.hostname();
  const raw = readMachineId() || `${hostname}|${firstMac()}`;
  cached = {
    id: crypto.createHash("sha256").update(raw).digest("hex").slice(0, 16),
    hostname,
    os: process.platform,
    arch: process.arch,
  };
  return cached;
}
