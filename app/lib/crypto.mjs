// Envelope: "BAGS"(4) | version(1) | kdf(1: 0=raw key, 1=scrypt) | salt(16) | nonce(12) | tag(16) | ciphertext
// Header bytes [0, 34) are authenticated as GCM AAD.
import crypto from "node:crypto";

export class WrongPasswordError extends Error {
  constructor(msg = "Wrong password") { super(msg); this.name = "WrongPasswordError"; }
}
export class CorruptFileError extends Error {
  constructor(msg = "File is damaged or not a BAGS vault file") { super(msg); this.name = "CorruptFileError"; }
}

const MAGIC = Buffer.from("BAGS");
const VERSION = 1;
const HEADER_LEN = 4 + 1 + 1 + 16 + 12; // 34
const TAG_LEN = 16;
let kdfN = 2 ** 17;

export function setKdfCostForTests(n) { kdfN = n; }

export function randomKey() { return crypto.randomBytes(32); }

function deriveKey(password, salt) {
  return new Promise((resolve, reject) =>
    crypto.scrypt(password.normalize("NFC"), salt, 32, { N: kdfN, r: 8, p: 1, maxmem: 256 * 1024 * 1024 },
      (err, key) => (err ? reject(err) : resolve(key))));
}

function seal(plain, key, kdf, salt) {
  const nonce = crypto.randomBytes(12);
  const header = Buffer.concat([MAGIC, Buffer.from([VERSION, kdf]), salt, nonce]);
  const c = crypto.createCipheriv("aes-256-gcm", key, nonce);
  c.setAAD(header);
  const ct = Buffer.concat([c.update(plain), c.final()]);
  return Buffer.concat([header, c.getAuthTag(), ct]);
}

function parse(blob) {
  if (!Buffer.isBuffer(blob) || blob.length < HEADER_LEN + TAG_LEN) throw new CorruptFileError();
  if (!blob.subarray(0, 4).equals(MAGIC) || blob[4] !== VERSION || (blob[5] !== 0 && blob[5] !== 1)) throw new CorruptFileError();
  return {
    header: blob.subarray(0, HEADER_LEN),
    kdf: blob[5],
    salt: blob.subarray(6, 22),
    nonce: blob.subarray(22, 34),
    tag: blob.subarray(34, 50),
    ct: blob.subarray(50),
  };
}

function open(p, key) {
  try {
    const d = crypto.createDecipheriv("aes-256-gcm", key, p.nonce);
    d.setAAD(p.header);
    d.setAuthTag(p.tag);
    return Buffer.concat([d.update(p.ct), d.final()]);
  } catch {
    throw new WrongPasswordError();
  }
}

export async function encryptWithPassword(plain, password) {
  const salt = crypto.randomBytes(16);
  return seal(plain, await deriveKey(password, salt), 1, salt);
}

export async function decryptWithPassword(blob, password) {
  const p = parse(blob);
  if (p.kdf !== 1) throw new CorruptFileError();
  return open(p, await deriveKey(password, p.salt));
}

export function encryptWithKey(plain, key) {
  return seal(plain, key, 0, Buffer.alloc(16));
}

export function decryptWithKey(blob, key) {
  const p = parse(blob);
  if (p.kdf !== 0) throw new CorruptFileError();
  return open(p, key);
}
