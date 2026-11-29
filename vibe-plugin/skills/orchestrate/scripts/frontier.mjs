#!/usr/bin/env node
// Ready-frontier calculator for orchestrate waves.
//
// Tickets are markdown files whose YAML frontmatter carries the machine
// contract written by /to-tickets:
//   status: ready | triaged | implementing | reviewing | verifying |
//           ready_to_commit | done | merged | blocked   (missing => ready)
//   blocked-by: ["01", "03"]   (ids are filename stems; quote the ids)
//
// Usage: node frontier.mjs --dir <ticketsDir> [--json]
// Exit 0: graph valid (frontier may be empty). Exit 1: cycles or dangling blockers.
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";

const args = process.argv.slice(2);
const json = args.includes("--json");
const dirIdx = args.indexOf("--dir");
const ticketsDir = resolve(dirIdx !== -1 && args[dirIdx + 1] ? args[dirIdx + 1] : "docs/tickets");

const DONE = new Set(["done", "merged"]);
const ACTIVE = new Set(["implementing", "reviewing", "verifying", "ready_to_commit"]);
const STARTABLE = new Set(["ready", "pending", "triaged"]);

function parseFrontmatter(text) {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!m) return {};
  const fm = {};
  const lines = m[1].split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const kv = lines[i].match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (!kv) continue;
    const key = kv[1];
    const value = kv[2].trim();
    if (value === "") {
      const items = [];
      while (i + 1 < lines.length && /^\s*-\s+/.test(lines[i + 1])) {
        i++;
        items.push(lines[i].replace(/^\s*-\s+/, "").trim().replace(/^["']|["']$/g, ""));
      }
      fm[key] = items;
    } else if (value.startsWith("[") && value.endsWith("]")) {
      fm[key] = value
        .slice(1, -1)
        .split(",")
        .map((s) => s.trim().replace(/^["']|["']$/g, ""))
        .filter(Boolean);
    } else {
      fm[key] = value.replace(/^["']|["']$/g, "");
    }
  }
  return fm;
}

const tickets = new Map();
const errors = [];
try {
  for (const file of readdirSync(ticketsDir).filter((f) => f.endsWith(".md")).sort()) {
    const id = file.replace(/\.md$/, "");
    const text = readFileSync(join(ticketsDir, file), "utf8");
    const fm = parseFrontmatter(text);
    const titleMatch = text.match(/^#\s+(.+)$/m);
    tickets.set(id, {
      id,
      file,
      title: titleMatch ? titleMatch[1].trim() : id,
      status: String(fm.status ?? "ready").toLowerCase(),
      blockedBy: Array.isArray(fm["blocked-by"])
        ? fm["blocked-by"].map(String)
        : typeof fm["blocked-by"] === "string" && fm["blocked-by"] !== ""
          ? [fm["blocked-by"]]
          : [],
    });
  }
} catch (e) {
  errors.push(`cannot read tickets dir ${ticketsDir}: ${e.message}`);
}

// Resolve blocked-by ids: an id may be a full filename stem ("01-login-schema")
// or the zero-padded number ("01") when tickets are named like "01-title.md".
const byNum = new Map();
for (const t of tickets.values()) {
  const n = t.id.match(/^\d+/)?.[0];
  if (!n) continue;
  if (byNum.has(n)) errors.push(`numeric ticket id "${n}" is ambiguous (${byNum.get(n)} and ${t.id})`);
  else byNum.set(n, t.id);
}
const resolveId = (raw) => (tickets.has(raw) ? raw : (byNum.get(raw) ?? null));
for (const t of tickets.values()) {
  t.blockedBy = t.blockedBy.map((raw) => {
    const r = resolveId(raw);
    if (!r) errors.push(`ticket ${t.id} is blocked by unknown ticket "${raw}" (dangling blocker)`);
    return r ?? raw;
  });
}

// Cycle detection among unfinished tickets; edges into done tickets are satisfied.
const color = new Map();
const stack = [];
const cycles = [];
function dfs(id) {
  color.set(id, 1);
  stack.push(id);
  for (const b of tickets.get(id).blockedBy) {
    if (!tickets.has(b) || DONE.has(tickets.get(b).status)) continue;
    const c = color.get(b) ?? 0;
    if (c === 1) cycles.push([...stack.slice(stack.indexOf(b)), b]);
    else if (c === 0) dfs(b);
  }
  stack.pop();
  color.set(id, 2);
}
for (const t of tickets.values()) {
  if ((color.get(t.id) ?? 0) === 0 && !DONE.has(t.status)) dfs(t.id);
}
for (const c of cycles) errors.push(`dependency cycle: ${[...new Set(c)].join(" -> ")}`);

const done = [];
const active = [];
const ready = [];
const blocked = [];
for (const t of [...tickets.values()].sort((a, b) => a.id.localeCompare(b.id))) {
  if (DONE.has(t.status)) done.push(t.id);
  else if (t.status === "blocked") blocked.push({ id: t.id, waitingOn: ["(marked blocked)"] });
  else if (ACTIVE.has(t.status)) active.push(t.id);
  else if (STARTABLE.has(t.status)) {
    const waitingOn = t.blockedBy.filter((b) => !DONE.has(tickets.get(b)?.status ?? ""));
    if (waitingOn.length === 0) ready.push({ id: t.id, title: t.title });
    else blocked.push({ id: t.id, waitingOn });
  } else errors.push(`ticket ${t.id} has unknown status "${t.status}"`);
}

const result = { ticketsDir, errors, ready, active, blocked, done };
if (json) console.log(JSON.stringify(result, null, 2));
else {
  if (errors.length) {
    console.log("GRAPH ERRORS:");
    for (const e of errors) console.log(`  - ${e}`);
  }
  console.log(`ready:    ${ready.map((t) => `${t.id} (${t.title})`).join(", ") || "(none)"}`);
  console.log(`active:   ${active.join(", ") || "(none)"}`);
  console.log(`blocked:  ${blocked.map((b) => `${b.id} (waiting on ${b.waitingOn.join(", ")})`).join(", ") || "(none)"}`);
  console.log(`done:     ${done.join(", ") || "(none)"}`);
}
process.exit(errors.length ? 1 : 0);
