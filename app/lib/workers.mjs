// Team workers are logins (not tools): several Claude and Codex accounts can work at once.

// How a failed agent run is classified. Only the END of the output is inspected (stderr tail + last 2 KB),
// because agent transcripts quote command output that may mention "429" or "quota" for unrelated reasons.
//   limit     → this account ran out: hand its part to another login, don't use it again this run
//   transient → server busy / short rate limit: retry the same login once
//   error     → ordinary failure: the part is marked failed
export const LIMIT_PATTERNS = /usage limit|insufficient_quota|rate_limit_error|hit your (usage )?limit|out of credits|exceeded your current quota|quota exceeded|credit balance is too low|limit reached|usage cap/i;
export const TRANSIENT_PATTERNS = /overloaded|too many requests|\b(429|529)\b[^\n]{0,40}(too many|overload|rate)/i;

export function classifyFailure({ text, code, tail }) {
  if (code === 0) return "ok";
  const end = tail ?? String(text || "").slice(-2048);
  if (LIMIT_PATTERNS.test(end)) return "limit";
  if (TRANSIENT_PATTERNS.test(end)) return "transient";
  return "error";
}

export function isLimitError(text, code) {
  return classifyFailure({ text, code }) === "limit";
}

const TOOL = { claude: "Claude", codex: "Codex" };
const PALETTE = [209, 75, 114, 177, 221, 45, 203, 150];

const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "login";

export function makeWorkers(profiles) {
  const used = new Set();
  return profiles.map((profile, i) => {
    const base = `${profile.tool}-${slug(profile.name)}`;
    let id = base;
    for (let n = 2; used.has(id); n++) id = `${base}-${n}`;
    used.add(id);
    return { id, tool: profile.tool, profile, label: `${TOOL[profile.tool]}·${profile.name}`, color: PALETTE[i % PALETTE.length] };
  });
}

export function tagFor(worker, phase, tty) {
  const t = `[${worker.label} · ${phase}]`;
  return tty ? `\x1b[38;5;${worker.color}m${t}\x1b[0m ` : `${t} `;
}
