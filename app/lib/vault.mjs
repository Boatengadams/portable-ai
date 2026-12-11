import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import {
  encryptWithPassword, decryptWithPassword, encryptWithKey, decryptWithKey, randomKey,
  WrongPasswordError, CorruptFileError, setKdfCostForTests,
} from "./crypto.mjs";
import { packDir, unpackDir, DEFAULT_HOME_EXCLUDE } from "./archive.mjs";
import { atomicWrite, exists, pidAlive } from "./fsutil.mjs";

export { WrongPasswordError, setKdfCostForTests };

export class VaultDamagedError extends Error {
  constructor(hasBackup) {
    super("The login vault on this USB is damaged.");
    this.name = "VaultDamagedError";
    this.hasBackup = hasBackup;
  }
}
export class VaultLockedError extends Error {
  constructor(info) {
    super(`The vault is already open in another BAGS launcher (${info.hostname || "unknown computer"}, since ${String(info.startedAt || "").slice(0, 16).replace("T", " ")}).`);
    this.name = "VaultLockedError";
    this.info = info;
  }
}
export class DuplicateNameError extends Error {
  constructor(tool, name) { super(`A ${tool} login named "${name}" already exists.`); this.name = "DuplicateNameError"; }
}

const now = () => new Date().toISOString();

export class Vault {
  #password;
  constructor(dir, password, data) {
    this.dir = dir;
    this.#password = password;
    this.data = data;
  }

  static file(dir) { return path.join(dir, "vault.enc"); }

  static exists(dir) { return exists(Vault.file(dir)); }

  static async create(dir, password) {
    await fs.mkdir(path.join(dir, "profiles"), { recursive: true });
    const v = new Vault(dir, password, { version: 1, profiles: [], devices: {} });
    await v.save();
    return v;
  }

  static async open(dir, password) {
    const blob = await fs.readFile(Vault.file(dir));
    let plain;
    const bak = Vault.file(dir) + ".bak";
    try {
      plain = await decryptWithPassword(blob, password);
    } catch (e) {
      if (e instanceof CorruptFileError) throw new VaultDamagedError(await exists(bak));
      if (e instanceof WrongPasswordError && (await exists(bak))) {
        // A damaged body also fails authentication. If the backup opens with this password, it's damage, not a typo.
        try {
          await decryptWithPassword(await fs.readFile(bak), password);
          throw new VaultDamagedError(true);
        } catch (e2) {
          if (e2 instanceof VaultDamagedError) throw e2;
        }
      }
      throw e;
    }
    let data;
    try {
      data = JSON.parse(plain.toString("utf8"));
      if (!Array.isArray(data.profiles) || typeof data.devices !== "object") throw new Error("shape");
    } catch {
      throw new VaultDamagedError(await exists(Vault.file(dir) + ".bak"));
    }
    await fs.mkdir(path.join(dir, "profiles"), { recursive: true });
    data.profiles = data.profiles.filter((p) => !p.pending);
    return new Vault(dir, password, data);
  }

  static async restoreBackup(dir) {
    await Vault.restoreFrom(dir, Vault.file(dir) + ".bak");
  }

  // Use `file` as the vault. A damaged current vault is kept aside, never deleted.
  static async restoreFrom(dir, file) {
    const f = Vault.file(dir);
    if (await exists(f)) await fs.rename(f, `${f}.damaged-${Date.now()}`);
    await fs.copyFile(file, f);
  }

  // vault.enc is missing: is there a backup or an interrupted save we can recover from?
  static async findRecovery(dir) {
    if (await exists(Vault.file(dir))) return null;
    let names = [];
    try { names = await fs.readdir(dir); } catch { return null; }
    const candidates = ["vault.enc.bak", ...names.filter((n) => n.startsWith("vault.enc.tmp-")).sort()];
    for (const n of candidates) {
      try {
        const head = (await fs.readFile(path.join(dir, n))).subarray(0, 4).toString();
        if (head === "BAGS") return path.join(dir, n);
      } catch { /* not there */ }
    }
    return null;
  }

  static async acquireLock(dir, { deviceId, hostname }, { force = false } = {}) {
    const lockFile = path.join(dir, ".lock");
    if (!force) {
      let info = null;
      try { info = JSON.parse(await fs.readFile(lockFile, "utf8")); } catch { /* none or garbage */ }
      if (info && !(info.deviceId === deviceId && !pidAlive(info.pid))) throw new VaultLockedError(info);
    }
    const mine = { pid: process.pid, deviceId, hostname, startedAt: new Date().toISOString() };
    await fs.writeFile(lockFile, JSON.stringify(mine));
    return {
      async release() {
        try {
          const cur = JSON.parse(await fs.readFile(lockFile, "utf8"));
          if (cur.pid === mine.pid && cur.startedAt === mine.startedAt) await fs.rm(lockFile, { force: true });
        } catch { /* already gone */ }
      },
    };
  }

  async save() {
    const f = Vault.file(this.dir);
    const blob = await encryptWithPassword(Buffer.from(JSON.stringify(this.data)), this.#password);
    if (await exists(f)) {
      // Only keep a backup of a file that is at least structurally valid.
      const cur = await fs.readFile(f);
      if (cur.subarray(0, 4).toString() === "BAGS") await atomicWrite(f + ".bak", cur);
    }
    await atomicWrite(f, blob);
  }

  // New password + fresh per-profile keys. Crash-safe: the old key is kept as prevKey until every home is rotated.
  async changePassword(newPassword) {
    this.#password = newPassword;
    for (const p of this.data.profiles) {
      p.prevKey = p.prevKey || p.key;
      p.key = randomKey().toString("base64");
    }
    await this.save();
    for (const p of this.data.profiles) {
      let blob;
      try { blob = await fs.readFile(this.#homeFile(p.id)); } catch { delete p.prevKey; continue; }
      let plain;
      try { plain = decryptWithKey(blob, Buffer.from(p.prevKey, "base64")); } catch { plain = decryptWithKey(blob, Buffer.from(p.key, "base64")); }
      await atomicWrite(this.#homeFile(p.id), encryptWithKey(plain, Buffer.from(p.key, "base64")));
      delete p.prevKey;
    }
    await this.save();
    // Replace the backup too, so the old password opens nothing.
    await atomicWrite(Vault.file(this.dir) + ".bak", await fs.readFile(Vault.file(this.dir)));
  }

  // ---- profiles ----
  profiles(tool) {
    return this.data.profiles
      .filter((p) => !tool || p.tool === tool)
      .sort((a, b) => (b.lastUsedAt || "").localeCompare(a.lastUsedAt || ""));
  }

  profile(id) { return this.data.profiles.find((p) => p.id === id); }

  addProfile({ tool, name, kind, secret, pending = false }) {
    name = String(name).trim();
    if (this.data.profiles.some((p) => p.tool === tool && p.name.toLowerCase() === name.toLowerCase())) {
      throw new DuplicateNameError(tool, name);
    }
    const p = {
      id: crypto.randomBytes(6).toString("hex"),
      tool, name, kind,
      key: randomKey().toString("base64"),
      createdAt: now(),
      lastUsedAt: "",
    };
    if (secret !== undefined) p.secret = secret;
    if (pending) p.pending = true; // half-made login (e.g. Ctrl+C during sign-in): never saved, dropped on next open
    this.data.profiles.push(p);
    return p;
  }

  renameProfile(id, name) {
    const p = this.profile(id);
    if (!p) return;
    if (this.data.profiles.some((q) => q !== p && q.tool === p.tool && q.name.toLowerCase() === name.toLowerCase())) {
      throw new DuplicateNameError(p.tool, name);
    }
    p.name = name;
  }

  touchProfile(id) {
    const p = this.profile(id);
    if (p) p.lastUsedAt = now();
  }

  async deleteProfile(id) {
    this.data.profiles = this.data.profiles.filter((p) => p.id !== id);
    for (const d of Object.values(this.data.devices)) {
      for (const k of ["claude", "codex"]) if (d.lastProfile?.[k] === id) delete d.lastProfile[k];
    }
    await fs.rm(this.#homeFile(id), { force: true });
    await this.save();
  }

  #homeFile(id) { return path.join(this.dir, "profiles", `${id}.enc`); }

  async saveProfileHome(id, dir) {
    const p = this.profile(id);
    if (!p) throw new Error(`Unknown profile ${id}`);
    const buf = await packDir(dir, { exclude: DEFAULT_HOME_EXCLUDE });
    await atomicWrite(this.#homeFile(id), encryptWithKey(buf, Buffer.from(p.key, "base64")));
  }

  async loadProfileHome(id, dir) {
    const p = this.profile(id);
    if (!p) throw new Error(`Unknown profile ${id}`);
    let blob;
    try { blob = await fs.readFile(this.#homeFile(id)); } catch (e) { if (e.code === "ENOENT") return false; throw e; }
    let plain;
    try {
      plain = decryptWithKey(blob, Buffer.from(p.key, "base64"));
    } catch (e) {
      if (!p.prevKey) throw e;
      plain = decryptWithKey(blob, Buffer.from(p.prevKey, "base64"));
    }
    await unpackDir(plain, dir);
    return true;
  }

  // ---- devices ----
  device(id) { return this.data.devices[id]; }

  devices() {
    return Object.values(this.data.devices).sort((a, b) => b.lastSeen.localeCompare(a.lastSeen));
  }

  upsertDevice(id, { name, hostname, os, arch }) {
    const t = now();
    const d = this.data.devices[id] || { id, name: name || hostname, firstSeen: t, lastProfile: {} };
    if (name) d.name = name;
    Object.assign(d, { hostname, os, arch, lastSeen: t });
    this.data.devices[id] = d;
    return d;
  }

  setLastProfile(id, slot, value) {
    const d = this.data.devices[id];
    if (d) d.lastProfile = { ...d.lastProfile, [slot]: value };
  }

  renameDevice(id, name) { if (this.data.devices[id]) this.data.devices[id].name = name; }

  forgetDevice(id) { delete this.data.devices[id]; }
}
