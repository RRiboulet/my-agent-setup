#!/usr/bin/env node
// post_agent hook (main session only): the settlement gate for orchestrate waves.
// While the wave is active it parks (allows) until no children are outstanding
// and every ticket has reached a terminal status (done, merged, blocked); at that
// settle boundary it runs the wave's verifyCommand. A failure denies settlement
// and injects the output tail as retry feedback. Fails open on any error or
// unreadable state. Vibe budgets post_llm+post_agent denials at 3 per turn,
// which plays the role of the pi gate's attemptCap.
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";

const readStdinJson = () => {
  try { return JSON.parse(readFileSync(0, "utf8")); } catch { return null; }
};

const payload = readStdinJson();
if (!payload) process.exit(0);
const cwd = typeof payload.cwd === "string" && payload.cwd ? payload.cwd : process.cwd();

let state = null;
try { state = JSON.parse(readFileSync(join(cwd, ".vibe", "wave.json"), "utf8")); } catch { /* no wave */ }
if (!state || state.active !== true) process.exit(0);
if (Number(state.outstanding ?? 0) > 0) process.exit(0); // children live: park
const verifyCommand = state.verifyCommand;
if (typeof verifyCommand !== "string" || verifyCommand.trim() === "") process.exit(0);

// Park until every ticket is terminal; fail open if tickets cannot be read.
const TERMINAL = new Set(["done", "merged", "blocked"]);
if (typeof state.ticketsDir !== "string" || state.ticketsDir.trim() === "") process.exit(0);
const ticketsDir = resolve(cwd, state.ticketsDir);
let files;
try { files = readdirSync(ticketsDir); } catch { process.exit(0); }
const statusOf = (file) => {
  try {
    const text = readFileSync(join(ticketsDir, file), "utf8");
    const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
    // A file without the frontmatter block is not a ticket (a README, notes):
    // reading it as "ready" would park the gate on it forever, so skip it.
    if (!m) return null;
    const s = m[1].match(/^status:\s*(.+)\s*$/m)?.[1] ?? "ready";
    return s.trim().replace(/^["']|["']$/g, "").toLowerCase();
  } catch { return null; }
};
const openTicket = files
  .filter((f) => f.endsWith(".md"))
  .some((f) => {
    const st = statusOf(f);
    return st !== null && !TERMINAL.has(st);
  });
if (openTicket) process.exit(0); // wave still has open tickets: park

// Settle boundary: run the verification command. The 240s inner timeout sits
// under the hooks.toml 300s hook timeout so this script's own ETIMEDOUT deny
// message reaches the turn instead of the hook runner's kill.
const res = spawnSync(verifyCommand, { cwd, shell: true, encoding: "utf8", timeout: 240000, maxBuffer: 8 * 1024 * 1024 });
if (!res.error && res.status === 0) process.exit(0);

const tail = `${res.stdout ?? ""}\n${res.stderr ?? ""}`.trim().split(/\r?\n/).filter(Boolean).slice(-25).join("\n");
const reason =
  res.error && res.error.code === "ETIMEDOUT"
    ? `Wave verification timed out after 240s: ${verifyCommand}. Fix it or mark the ticket blocked before finishing.`
    : `Wave verification failed (exit ${res.status ?? "?"}): ${verifyCommand}\nFix the failures or mark the ticket blocked, then finish:\n${tail}`;
process.stdout.write(JSON.stringify({ decision: "deny", reason }));
process.exit(0);
