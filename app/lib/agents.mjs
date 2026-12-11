// Command builders for running Claude Code / Codex. Pure functions; spawning happens elsewhere.

// Codex runs without its shared background server: the server would outlive the session (and its
// unlocked login) and, on Windows, refuses session folders it doesn't consider private.
export function interactiveCommand(tool, bin, extraArgs = []) {
  if (tool === "codex" && !extraArgs.includes("--no-daemon")) return { cmd: bin, args: ["--no-daemon", ...extraArgs] };
  return { cmd: bin, args: [...extraArgs] };
}

// Team mode runs agents headless with every permission auto-approved (the user chose speed over prompts).
// The quick "split" step uses low effort; building, reviewing and fixing use medium.
export function headlessCommand(tool, bin, { phase, workdir, outFile, prompt }) {
  const effort = phase === "split" ? "low" : "medium";
  if (tool === "claude") {
    return {
      cmd: bin,
      args: ["-p", "--dangerously-skip-permissions", "--output-format", "text", "--effort", effort],
      stdinText: prompt,
    };
  }
  if (tool === "codex") {
    return {
      cmd: bin,
      args: ["exec", "--dangerously-bypass-approvals-and-sandbox", "--skip-git-repo-check", "-c", `model_reasoning_effort="${effort}"`, "-C", workdir, "-o", outFile, "-"],
      stdinText: prompt,
    };
  }
  throw new Error(`Unknown tool ${tool}`);
}

// Offline check that a login is configured (does not spend tokens).
export function statusCommand(tool, bin) {
  return tool === "claude" ? { cmd: bin, args: ["auth", "status", "--text"] } : { cmd: bin, args: ["login", "status"] };
}
