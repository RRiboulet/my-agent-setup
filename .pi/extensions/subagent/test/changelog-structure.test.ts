// Structural guards for CHANGELOG.md.
//
// Risk covered: the changelog is a hand-maintained markdown file that every
// release depends on, and nothing else in the suite reads it. A structural
// mistake is therefore invisible until a release is cut — which is exactly how
// `### Unreleased` spent its life nested inside `## v1.0.0`, where appending
// worked fine and tagging did not.
//
// These assertions are about shape, not wording. They should fail when a heading
// moves to the wrong level, appears twice, or lands in the wrong order; they
// should not fail because an entry was reworded.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import * as path from "node:path";
import { test } from "node:test";

const CHANGELOG = path.join(import.meta.dirname, "..", "..", "..", "..", "CHANGELOG.md");
const SKILL = path.join(import.meta.dirname, "..", "..", "..", "..", "skills", "update-changelog", "SKILL.md");

/** Heading lines of the given level, e.g. `## v1.0.0 — 2026-10-02`. */
async function headings(level: number): Promise<string[]> {
	const text = await readFile(CHANGELOG, "utf8");
	const prefix = "#".repeat(level) + " ";
	return text
		.split("\n")
		.filter((line) => line.startsWith(prefix) && !line.startsWith(prefix + "#"))
		.map((line) => line.slice(prefix.length).trim());
}

/** `v1.2.3` from a heading's leading version token. */
function versionOf(heading: string): [number, number, number] | undefined {
	const match = /^v?(\d+)\.(\d+)\.(\d+)/.exec(heading);
	return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : undefined;
}

// The block labels a section may use, in the order sections are expected to run
// them. `skills/update-changelog/SKILL.md` is the authority on the set and its
// order, and the sync test below parses the canonical list back out of that
// skill so either side drifting fails. Until 2026-12 the two copies were
// exactly that: the skill's local adaptation listed only Added/Fixed/
// Maintenance/Features/Fixes plus a "pruned for a first iteration" note, while
// the checker (and every release since v3.0.0, which runs
// Added/Removed/Changed) also knew `Removed:` and `Changed:`. Prose headings
// (e.g. `Fixes to the handoff work, …:`) are not pinned; the checker only
// recognizes these seven.
const BLOCK_LABELS = [
	"Added:",
	"Fixed:",
	"Maintenance:",
	"Features:",
	"Fixes:",
	"Removed:",
	"Changed:",
];

/** Order violations within one section's text, in the checker's message format. */
function labelOrderErrors(section: string): string[] {
	const lines = section.split("\n");
	const positions = BLOCK_LABELS
		.map((label) => ({ label, at: lines.findIndex((line) => line.trimEnd() === label) }))
		.filter((entry) => entry.at !== -1);
	const errors: string[] = [];
	for (const [index, entry] of positions.entries()) {
		const previous = positions[index - 1];
		if (!previous) continue;
		if (!(previous.at < entry.at)) {
			errors.push(`section "${lines[0]}" has ${entry.label} before ${previous.label}`);
		}
	}
	return errors;
}

/** The canonical ordered label list, parsed out of SKILL.md's local adaptation. */
function skillLabelList(skillText: string): string[] {
	// Anchored on the distinctive bullet that states the order, cut at the next
	// blank line, so nothing else in the skill can corrupt the parse. Only
	// single-word `` `Label:` `` tokens count: the prose headings the bullet also
	// cites are multi-word and must not leak into the list.
	const anchor = "Sections are plain-text headings, never bold";
	const at = skillText.indexOf(anchor);
	assert.ok(at !== -1, "skills/update-changelog/SKILL.md no longer states its canonical label order");
	// The list is bullet without blank lines, so cut at the next `- ` bullet (or
	// any blank line) rather than trusting paragraph breaks to separate them.
	const ends = [skillText.indexOf("\n- ", at), skillText.indexOf("\n\n", at)].filter((end) => end !== -1);
	const paragraph = skillText.slice(at, ends.length > 0 ? Math.min(...ends) : undefined);
	const labels = [...paragraph.matchAll(/`([A-Z][a-z]+):`/g)].map((m) => `${m[1]}:`);
	assert.ok(labels.length >= 2, "found no `Label:` entries in SKILL.md's canonical-order bullet");
	return labels;
}

test("BLOCK_LABELS matches skills/update-changelog/SKILL.md's canonical list", () => {
	// The checker once knew three more labels than the skill it cites as
	// authority — the doc and the code had drifted apart with nobody to catch
	// it. This pins them together: edit either list without the other and this
	// fails.
	assert.deepEqual(BLOCK_LABELS, skillLabelList(readFileSync(SKILL, "utf8")));
});

test("fixture: a section running Added:/Removed:/Changed: passes the order check", () => {
	// Synthetic coverage, independent of the live file's text: the live changelog
	// only exercises the labels today's entries happen to use, so v3.0.0's
	// Added/Removed/Changed shape is pinned here in miniature.
	assert.deepEqual(
		labelOrderErrors("## Unreleased\n\nAdded:\n- Added a thing.\n\nRemoved:\n- Removed a thing.\n\nChanged:\n- Changed a thing.\n"),
		[],
	);
});

test("fixture: blocks out of canonical order are rejected", () => {
	// Removed: before Added: — the checker must name the violation, not shrug.
	assert.deepEqual(
		labelOrderErrors("## Unreleased\n\nRemoved:\n- Removed a thing.\n\nAdded:\n- Added a thing.\n"),
		['section "## Unreleased" has Removed: before Added:'],
	);
});

test("`## Unreleased` exists exactly once, at heading level 2", async () => {
	// It was an H3 inside the newest release for the life of v1.0.0. Nothing
	// about that broke day-to-day appending; it broke at tagging time.
	assert.deepEqual(await headings(2), [
		"Unreleased",
		...(await headings(2)).slice(1),
	]);
	assert.equal((await headings(2)).filter((h) => h === "Unreleased").length, 1);
});

test("no `Unreleased` heading is nested inside a release", async () => {
	// The specific regression: `### Unreleased` under `## v1.0.0`.
	for (const level of [3, 4]) {
		assert.equal(
			(await headings(level)).filter((h) => h.toLowerCase() === "unreleased").length,
			0,
			`an Unreleased heading at level ${level} would be nested inside a release`,
		);
	}
});

test("`Unreleased` precedes every released version", async () => {
	const level2 = await headings(2);
	const unreleasedAt = level2.indexOf("Unreleased");
	assert.notEqual(unreleasedAt, -1);
	const releases = level2.filter((h) => versionOf(h) !== undefined);
	assert.ok(releases.length > 0, "expected at least one released version to order against");
	assert.equal(unreleasedAt, 0, "Unreleased is the newest section, so it comes first");
});

test("released versions are in strictly descending order", async () => {
	// Appending a release below the previous one reads fine and breaks every
	// reader's assumption about what the top of the file means.
	const releases = (await headings(2)).map(versionOf).filter((v): v is [number, number, number] => v !== undefined);
	for (const [index, version] of releases.entries()) {
		const next = releases[index + 1];
		if (!next) break;
		assert.ok(
			version[0] > next[0] || (version[0] === next[0] && (version[1] > next[1] || (version[1] === next[1] && version[2] > next[2]))),
			`v${version.join(".")} is not newer than the v${next.join(".")} that follows it`,
		);
	}
});

test("only the newest major keeps its releases in the file", async () => {
	// Retention policy (AGENTS.md's rule table): the file carries `## Unreleased`
	// plus the newest major's releases; every older major lives in its tags,
	// read back with `git show vX.Y.Z:CHANGELOG.md`. Nothing in the release
	// workflow forces a prune, so a file that kept appending reached 4,400
	// lines with releases no reader scrolls to. Starting a new major is the one
	// moment the older sections are redundant: git already has them.
	const versions = (await headings(2)).map(versionOf).filter((v): v is [number, number, number] => v !== undefined);
	assert.ok(versions.length > 0, "expected at least one released version to check");
	const newestMajor = Math.max(...versions.map(([major]) => major));
	const older = versions.filter(([major]) => major !== newestMajor).map((v) => `v${v.join(".")}`);
	assert.deepEqual(
		older,
		[],
		`only v${newestMajor}.x releases belong in CHANGELOG.md; drop these and read them from their tags with \`git show vX.Y.Z:CHANGELOG.md\``,
	);
});

test("each release section has exactly one label per kind", async () => {
	// Two `Fixed:` blocks in one section is how the file ended up with fixes
	// above features after a section was inserted at the top.
	const text = await readFile(CHANGELOG, "utf8");
	const sections = text.split(/^## /m).slice(1); // drop the `# Changelog` title block
	for (const section of sections) {
		if (versionOf(section.split("\n")[0]) === undefined) continue; // not a release
		for (const label of BLOCK_LABELS) {
			const count = section.split("\n").filter((line) => line.trimEnd() === label).length;
			assert.ok(count <= 1, `section "${section.split("\n")[0]}" has ${count} "${label}" blocks`);
		}
	}
});

test("within a section, blocks run in canonical label order", async () => {
	// Per section, not across the whole file. The first `## Unreleased` section
	// may legitimately open with `Fixed:` while a later release section opens
	// with `Added:` — the file is newest-first, so the first occurrence of each
	// label says nothing about the order inside any one section. This version of
	// the check assumed otherwise and failed the first time a new section opened
	// with a fix rather than a feature. The set and order come from
	// `skills/update-changelog/SKILL.md` (see BLOCK_LABELS); only the relative
	// order of the labels a section actually uses is pinned, so a section that
	// runs Added/Removed/Changed satisfies it without naming Fixed/Maintenance.
	const text = await readFile(CHANGELOG, "utf8");
	const sections = text.split(/^## /m).slice(1);
	let checked = 0;
	for (const section of sections) {
		const labelled = section.split("\n").filter((line) => BLOCK_LABELS.includes(line.trimEnd())).length;
		if (labelled >= 2) checked += 1;
		assert.deepEqual(labelOrderErrors(section), []);
	}
	assert.ok(checked > 0, "expected at least one section with two or more labelled blocks");
});
