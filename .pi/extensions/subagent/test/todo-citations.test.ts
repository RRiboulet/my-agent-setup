// Guards every tracked markdown file against citations to todo records.
//
// Risk covered: todo records under `.pi/todos/` are ephemeral session state —
// they are never committed, so any doc that cites one by id (`TODO-914d99f8`)
// points at a record unreachable from a fresh checkout and rots by design.
// Nothing else in the suite reads those docs, so a dangling citation is
// invisible until someone follows it.
//
// The assertion is about the pattern, not wording: it should fail whenever a
// doc cites a todo id, and pass when the decision is cited inline instead.
// Format-describing prose like `TODO-<hex>` uses a placeholder and must not
// match.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import * as path from "node:path";
import { execFileSync } from "node:child_process";
import { test } from "node:test";

const ROOT = path.join(import.meta.dirname, "..", "..", "..", "..");

/** Every tracked markdown file in the repo. */
function trackedDocs(): string[] {
	const listing = execFileSync(
		"git",
		["ls-files", "*.md"],
		{ cwd: ROOT, encoding: "utf8" },
	);
	return listing
		.split("\n")
		.filter((file) => file.endsWith(".md"))
		.filter((file) => !file.includes(".worktrees/") && !file.includes("node_modules/"));
}

test("tracked docs cite todo decisions inline, not by todo id", async () => {
	const offenders: string[] = [];
	for (const file of trackedDocs()) {
		const text = await readFile(path.join(ROOT, file), "utf8");
		const matches = text.match(/TODO-[0-9a-fA-F]{6,}/g);
		if (matches) offenders.push(`${file}: ${matches.join(", ")}`);
	}
	assert.deepEqual(
		offenders,
		[],
		`docs cite todo ids, but todo records under .pi/todos are ephemeral session state; cite the decision inline instead of by todo id:\n${offenders.join("\n")}`,
	);
});
