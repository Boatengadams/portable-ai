// Helper for session.test.mjs: opens a session, then waits for a signal.
import fs from "node:fs/promises";
import path from "node:path";
import { Vault, setKdfCostForTests } from "../../lib/vault.mjs";
import { openSession, installSignalCleanup, activeSessions } from "../../lib/session.mjs";

setKdfCostForTests(2 ** 10);
const [vdir, cache] = process.argv.slice(2);
const v = await Vault.create(vdir, "password1");
const p = v.addProfile({ tool: "codex", name: "sig", kind: "subscription" });
await v.save();
const s = await openSession(v, p, { cache });
await fs.writeFile(path.join(s.home, "auth.json"), "saved-on-signal");
installSignalCleanup(activeSessions);
process.stdout.write(JSON.stringify({ dir: s.dir, id: p.id }) + "\n");
setInterval(() => {}, 1000);
