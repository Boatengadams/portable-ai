import fs from "node:fs/promises";
import crypto from "node:crypto";

export async function atomicWrite(file, data) {
  const tmp = `${file}.tmp-${crypto.randomBytes(4).toString("hex")}`;
  const fh = await fs.open(tmp, "w", 0o600);
  try {
    await fh.writeFile(data);
    await fh.sync();
  } finally {
    await fh.close();
  }
  try {
    await renameWithRetry(tmp, file);
  } catch (e) {
    await fs.rm(tmp, { force: true });
    throw e;
  }
}

// Windows antivirus/indexers briefly lock fresh files on USB drives; retry those errors.
export async function renameWithRetry(from, to, { rename = fs.rename, tries = 6, delayMs = 150 } = {}) {
  for (let i = 1; ; i++) {
    try { return await rename(from, to); } catch (e) {
      if (i >= tries || !["EBUSY", "EPERM", "EACCES"].includes(e.code)) throw e;
      await new Promise((r) => setTimeout(r, delayMs * i));
    }
  }
}

// Delete a tree. If a folder inside is read-only (agents sometimes create those), unlock it and retry,
// so decrypted session homes are never left behind.
export async function rmrf(p) {
  try {
    await fs.rm(p, { recursive: true, force: true, maxRetries: 3 });
  } catch (e) {
    if (!["EACCES", "EPERM", "ENOTEMPTY"].includes(e.code)) throw e;
    await unlockTree(p);
    await fs.rm(p, { recursive: true, force: true, maxRetries: 3 });
  }
}

async function unlockTree(p) {
  let st;
  try { st = await fs.lstat(p); } catch { return; }
  if (!st.isDirectory()) { await fs.chmod(p, (st.mode & 0o777) | 0o600).catch(() => {}); return; }
  await fs.chmod(p, (st.mode & 0o777) | 0o700).catch(() => {});
  let names = [];
  try { names = await fs.readdir(p); } catch { return; }
  for (const n of names) await unlockTree(`${p}/${n}`);
}

export async function exists(p) {
  try { await fs.access(p); return true; } catch { return false; }
}

export function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; }
}
