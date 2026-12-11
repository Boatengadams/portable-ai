// Helper for minors.test.mjs: a launcher running an "agent" that writes to its home when told to stop.
import path from "node:path";
import { Vault, setKdfCostForTests } from "../../lib/vault.mjs";
import { openSession, installSignalCleanup } from "../../lib/session.mjs";
import { runInteractive } from "../../lib/logins.mjs";

setKdfCostForTests(2 ** 10);
const [vdir, cache] = process.argv.slice(2);
const v = await Vault.create(vdir, "password1");
const p = v.addProfile({ tool: "codex", name: "sig", kind: "subscription" });
await v.save();
const s = await openSession(v, p, { cache });
installSignalCleanup();
const agent = `
  const fs = require("fs");
  process.on("SIGTERM", () => setTimeout(() => {
    fs.writeFileSync(${JSON.stringify(path.join(s.home, "auth.json"))}, "written-by-agent-on-exit");
    process.exit(0);
  }, 300));
  setInterval(() => {}, 1000);
  console.error("agent-ready");
`;
const run = runInteractive(process.execPath, ["-e", agent], { env: process.env, stdinText: "" });
setTimeout(() => process.stdout.write(JSON.stringify({ dir: s.dir, id: p.id }) + "\n"), 300);
await run;
