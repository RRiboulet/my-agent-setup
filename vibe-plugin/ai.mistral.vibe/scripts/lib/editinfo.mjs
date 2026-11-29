// Shared edit/path helpers: the pi orchestrator's edit-sizing semantics
// (normalizeFilePath / countChangedLines / extractEditInfo) plus the tiny glob
// matcher used for `reservations` path patterns.

import { isAbsolute, relative, resolve } from "node:path";

export function normalizeFilePath(filePath, cwd) {
	const trimmed = String(filePath ?? "").trim();
	if (!trimmed) return "";
	const base = typeof cwd === "string" ? cwd.trim() : "";
	return base ? resolve(base, trimmed) : resolve(trimmed);
}

/**
 * Changed lines between two texts: the length of the differing middle after
 * trimming the common prefix/suffix (pi's countChangedLines).
 */
export function countChangedLines(oldText, newText) {
	const oldLines = oldText === "" ? [] : oldText.split(/\r?\n/);
	const newLines = newText === "" ? [] : newText.split(/\r?\n/);
	let start = 0;
	while (start < oldLines.length && start < newLines.length && oldLines[start] === newLines[start]) start += 1;
	let oldEnd = oldLines.length;
	let newEnd = newLines.length;
	while (oldEnd > start && newEnd > start && oldLines[oldEnd - 1] === newLines[newEnd - 1]) {
		oldEnd -= 1;
		newEnd -= 1;
	}
	return Math.max(oldEnd - start, newEnd - start);
}

/**
 * Extract { path, changedLines, isWrite } from a write_file/edit tool input.
 * Accepts `path`/`file_path` and `old_string`/`old_str`/`oldText` spellings.
 */
export function extractEditInfo(shortToolName, input, cwd) {
	const rec = typeof input === "object" && input !== null ? input : {};
	const rawPath =
		typeof rec.path === "string" ? rec.path : typeof rec.file_path === "string" ? rec.file_path : "";
	const filePath = normalizeFilePath(rawPath, cwd);

	if (shortToolName === "write_file" || shortToolName === "write") {
		const content = typeof rec.content === "string" ? rec.content : "";
		return { path: filePath, changedLines: countChangedLines("", content), isWrite: true };
	}

	if (Array.isArray(rec.edits)) {
		let total = 0;
		for (const item of rec.edits) {
			if (typeof item !== "object" || item === null) continue;
			const oldT =
				typeof item.oldText === "string" ? item.oldText : typeof item.old_str === "string" ? item.old_str : "";
			const newT =
				typeof item.newText === "string" ? item.newText : typeof item.new_str === "string" ? item.new_str : "";
			total += countChangedLines(oldT, newT);
		}
		return { path: filePath, changedLines: total, isWrite: false };
	}

	const oldText =
		typeof rec.oldText === "string"
			? rec.oldText
			: typeof rec.old_str === "string"
				? rec.old_str
				: typeof rec.old_string === "string"
					? rec.old_string
					: "";
	const newText =
		typeof rec.newText === "string"
			? rec.newText
			: typeof rec.new_str === "string"
				? rec.new_str
				: typeof rec.new_string === "string"
					? rec.new_string
					: "";
	return { path: filePath, changedLines: countChangedLines(oldText, newText), isWrite: false };
}

// --- glob matching for reservations -------------------------------------------

function globToRegExp(pattern) {
	let re = "";
	for (let i = 0; i < pattern.length; i += 1) {
		const ch = pattern[i];
		if (ch === "*") {
			if (pattern[i + 1] === "*") {
				re += ".*";
				i += 1;
				if (pattern[i + 1] === "/") i += 1; // `**/` also matches zero directories
			} else {
				re += "[^/]*";
			}
		} else if (ch === "?") {
			re += "[^/]";
		} else {
			re += ch.replace(/[.+^${}()|[\]\\]/g, "\\$&");
		}
	}
	return new RegExp(`^${re}$`);
}

/**
 * Match `value` (an absolute path, or a repo-relative path when the pattern is
 * relative and scope is "repo") against a glob. A pattern without a slash
 * matches the basename; `*` stays within one path segment, `**` crosses.
 */
export function globMatch(pattern, value) {
	const text = String(value ?? "");
	if (!pattern.includes("/")) return globToRegExp(pattern).test(text.split("/").pop() ?? "");
	return globToRegExp(pattern).test(text);
}

/**
 * Does `absPath` fall under the reservation glob? With lockScope "worktree"
 * (default) the glob is resolved against the project cwd and matched against
 * the absolute path; with "repo" a relative glob is also matched against the
 * repository-relative path, so one claim spans linked worktrees.
 */
export function reservationMatches(glob, absPath, cwd, lockScope, repoRoot) {
	const pattern = String(glob);
	if (isAbsolute(pattern)) return globMatch(pattern, absPath);
	const resolved = resolve(cwd, pattern);
	if (globMatch(resolved, absPath)) return true;
	if (lockScope === "repo" && repoRoot) {
		const rel = relative(repoRoot, absPath);
		if (!rel.startsWith("..") && globMatch(pattern, rel)) return true;
	}
	return false;
}
