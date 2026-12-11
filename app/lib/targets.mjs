import { TARGET_LIST } from "./platform.mjs";

export const TARGETS = TARGET_LIST;
export const NODE_VERSION = "24.22.2";
export const CLAUDE_BASE = "https://downloads.claude.ai/claude-code-releases";
export const CODEX_RELEASES_API = "https://api.github.com/repos/openai/codex/releases";

const NODE_NAME = {
  "linux-x64": "linux-x64.tar.gz",
  "linux-arm64": "linux-arm64.tar.gz",
  "darwin-x64": "darwin-x64.tar.gz",
  "darwin-arm64": "darwin-arm64.tar.gz",
  "win32-x64": "win-x64.zip",
};
const CODEX_TRIPLE = {
  "linux-x64": "x86_64-unknown-linux-musl",
  "linux-arm64": "aarch64-unknown-linux-musl",
  "darwin-x64": "x86_64-apple-darwin",
  "darwin-arm64": "aarch64-apple-darwin",
  "win32-x64": "x86_64-pc-windows-msvc",
};

export function sources(target, { claudeVersion, codexVersion, nodeVersion = NODE_VERSION }) {
  if (!NODE_NAME[target]) throw new Error(`Unknown target ${target}`);
  const win = target.startsWith("win32");
  const exe = win ? ".exe" : "";
  const archiveName = `node-v${nodeVersion}-${NODE_NAME[target]}`;
  const triple = CODEX_TRIPLE[target];
  const binaryInArchive = `bin/codex${exe}`;
  return {
    node: {
      archiveName,
      url: `https://nodejs.org/dist/v${nodeVersion}/${archiveName}`,
      shasumsUrl: `https://nodejs.org/dist/v${nodeVersion}/SHASUMS256.txt`,
      storedName: win ? `${target}.zip` : `${target}.tar.gz`,
    },
    claude: {
      platformKey: target,
      binaryName: `claude${exe}`,
      url: `${CLAUDE_BASE}/${claudeVersion}/${target}/claude${exe}`,
      manifestUrl: `${CLAUDE_BASE}/${claudeVersion}/manifest.json`,
    },
    codex: {
      assetName: `codex-package-${triple}.tar.gz`,
      binaryInArchive,
      binaryName: `bin/codex${exe}`,
      tag: `rust-v${codexVersion}`,
    },
  };
}
