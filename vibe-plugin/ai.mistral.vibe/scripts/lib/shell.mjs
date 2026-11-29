// Shared shell judging for the parent gate and the commit gate: the tokenizer
// and read-only allowlist kept from the tested parent-gate.mjs (re-keyed from
// the old state file to the orchestrator config), plus stage splitting and
// commit/push detection for the commit gate.
//
// Mirrors the pi orchestrator's direct-bash rules: single simple read-only
// commands (no chaining, subshells, redirects, or pipes beyond
// head/tail/wc/cat), read-only git/gh inspection, and `git add … && git
// commit …` bookkeeping (the commit gate separately authorizes the commit).

export const READ_ONLY_COMMANDS = new Set([
	"ls", "wc", "cat", "head", "tail", "less", "more", "nl",
	"grep", "rg", "ag", "ack", "find", "fd", "tree",
]);
export const GIT_READ_SUBCOMMANDS = new Set([
	"status", "diff", "log", "show", "rev-parse", "branch", "merge-base", "describe", "fetch",
]);
export const GH_READ = new Set(["auth status", "pr status", "pr list", "pr view", "pr diff", "run list", "run view", "issue list", "issue view", "release list", "release view"]);
const FIND_MUTATING_FLAGS = new Set(["-delete", "-exec", "-execdir", "-ok", "-okdir"]);
const ALLOWED_PIPE_SINKS = new Set(["head", "tail", "wc", "cat"]);
const GIT_COMMIT = /(?:^|[^A-Za-z0-9_])\s*git\s+(?:-{1,2}[A-Za-z][\w-]*(?:[ =]\S+)?\s+)*commit\b/;

/** Shell tools the parent gate judges (short names). */
export const SHELL_TOOLS = new Set(["bash", "git_bash", "powershell"]);
/** Background-process tool (short name). */
export const PROCESS_START = "process_start";

export function tokenize(text) {
	const tokens = [];
	let current = "";
	let has = false;
	let quote = null;
	for (const ch of text) {
		if (quote) {
			if (ch === quote) quote = null;
			else current += ch;
			continue;
		}
		if (ch === '"' || ch === "'") { quote = ch; has = true; continue; }
		if (/\s/.test(ch)) {
			if (has) { tokens.push(current); current = ""; has = false; }
			continue;
		}
		current += ch;
		has = true;
	}
	if (has) tokens.push(current);
	return tokens;
}

function stageAllowed(stage) {
	const tokens = tokenize(stage.trim());
	if (tokens.length === 0) return false;
	const cmd = tokens[0];
	if (cmd === "git") {
		// skip global flags like -C path
		let i = 1;
		while (i < tokens.length && tokens[i].startsWith("-")) {
			if (tokens[i] === "-C" || tokens[i] === "--git-dir" || tokens[i] === "--work-tree") i += 2;
			else i += 1;
		}
		const sub = tokens[i];
		if (!sub || !GIT_READ_SUBCOMMANDS.has(sub)) return false;
		return true;
	}
	if (cmd === "gh") {
		return GH_READ.has(tokens.slice(1, 3).join(" "));
	}
	if (!READ_ONLY_COMMANDS.has(cmd)) return false;
	if (cmd === "find" && tokens.slice(1).some((a) => FIND_MUTATING_FLAGS.has(a))) return false;
	return true;
}

export function isAllowedShellCommand(command) {
	const text = command.trim();
	// `git add ... && git commit ...` is the bookkeeping form; the commit
	// gate decides whether a commit is authorized right now.
	const andParts = text.split(/\s*&&\s*/);
	if (andParts.length === 2 && /^git\s+add\b/.test(andParts[0].trim()) && GIT_COMMIT.test(andParts[1])) {
		return true;
	}
	if (/(&&|\|\||;|>|<|`|\$\(|\()/.test(text)) return false; // chaining, redirects, subshells, command substitution
	const stages = text.split(/\s*\|\s*/);
	if (!stageAllowed(stages[0])) return false;
	for (const sink of stages.slice(1)) {
		const tokens = tokenize(sink.trim());
		if (tokens.length !== 1 || !ALLOWED_PIPE_SINKS.has(tokens[0])) return false;
	}
	return true;
}

// --- commit/push detection (commit gate) --------------------------------------

/** Split a command line into pipeline stages (`&&`, `||`, `;`, `|`, newlines). */
export function commandStages(command) {
	return String(command ?? "")
		.split(/\r?\n|&&|\|\||;|\|/)
		.map((stage) => stage.trim())
		.filter((stage) => stage.length > 0);
}

/** True when one stage of the command commits, pushes, or opens/merges a PR. */
export function isCommitLikeCommand(command) {
	for (const stage of commandStages(command)) {
		const tokens = tokenize(stage);
		if (tokens.length === 0) continue;
		if (tokens[0] === "git") {
			let i = 1;
			while (i < tokens.length && tokens[i].startsWith("-")) {
				if (tokens[i] === "-C" || tokens[i] === "--git-dir" || tokens[i] === "--work-tree") i += 2;
				else i += 1;
			}
			const sub = tokens[i];
			if (sub === "commit" || sub === "push") return true;
			continue;
		}
		if (tokens[0] === "gh" && tokens[1] === "pr" && (tokens[2] === "create" || tokens[2] === "merge")) return true;
	}
	return false;
}
