#!/usr/bin/env node
// pre_tool hook: while an orchestrate wave is active, deny `git commit`
// unless at least one ticket has frontmatter status ready_to_commit.
// Fails open on any error, missing state, or unreadable tickets dir.
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";

const readStdinJson = () => {
  try { return JSON.parse(readFileSync(0, "utf8")); } catch { return null; }
};

const payload = readStdinJson();
if (!payload) process.exit(0);
const cwd = typeof payload.cwd === "string" && payload.cwd ? payload.cwd : process.cwd();

let state = null;
try { state = JSON.parse(readFileSync(join(cwd, ".vibe", "wave.json"), "utf8")); } catch { /* no wave */ }
if (!state || state.active !== true || typeof state.ticketsDir !== "string") process.exit(0);

const command = payload?.tool_input?.command;
if (typeof command !== "string") process.exit(0);
// `git commit` as the subcommand: allows `git -C path commit` and wrapped
// forms (`sh -c 'git commit'`, `GIT_DIR=. git commit`, `xargs git commit`),
// but not read-only uses like `git log --grep=commit`.
const gitCommit = /(?:^|[^A-Za-z0-9_])\s*git\s+(?:-{1,2}[A-Za-z][\w-]*(?:[ =]\S+)?\s+)*commit\b/;
if (!gitCommit.test(command)) process.exit(0);

const ticketsDir = resolve(cwd, state.ticketsDir);
const statusOf = (file) => {
  try {
    const text = readFileSync(file, "utf8");
    const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
    if (!m) return null;
    const s = m[1].match(/^status:\s*(.+)\s*$/m);
    return s ? s[1].trim().replace(/^["']|["']$/g, "").toLowerCase() : null;
  } catch { return null; }
};

let files;
try { files = readdirSync(ticketsDir); } catch { process.exit(0); } // unreadable: fail open
const readyToCommit = files
  .filter((f) => f.endsWith(".md"))
  .some((f) => statusOf(join(ticketsDir, f)) === "ready_to_commit");
if (readyToCommit) process.exit(0);

process.stdout.write(JSON.stringify({
  decision: "deny",
  reason:
    `No ticket in ${state.ticketsDir} has status ready_to_commit, so git commit is blocked while the wave is active. ` +
    `Finish the ticket's review first (status ready_to_commit), or end the wave (set active: false in .vibe/wave.json).`,
}));
process.exit(0);
