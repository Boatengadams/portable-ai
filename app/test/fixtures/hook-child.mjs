import fs from "node:fs";
import { installSignalCleanup, addStopHook } from "../../lib/session.mjs";
installSignalCleanup(() => []);
addStopHook(() => fs.writeFileSync(process.argv[2], "stopped"));
process.stdout.write("ready\n");
setInterval(() => {}, 1000);
