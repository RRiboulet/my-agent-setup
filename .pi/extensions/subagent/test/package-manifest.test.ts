// The `pi` manifest in package.json is the only thing that makes this repo
// installable somewhere else, and it fails silently: with no manifest pi looks
// for conventional `extensions/` and `skills/` directories at the package root,
// finds none, and `pi install` reports success while loading nothing.
//
// So this asserts the manifest against the filesystem in both directions — every
// listed path exists, and every extension/skill in the tree is listed. Adding an
// extension and forgetting the manifest is the failure that actually happens.

import { DefaultResourceLoader } from "@earendil-works/pi-coding-agent";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { test } from "node:test";

const REPO_ROOT = path.resolve(new URL("../../../..", import.meta.url).pathname);
const manifest = JSON.parse(readFileSync(path.join(REPO_ROOT, "package.json"), "utf8")) as {
	name?: string;
	version?: string;
	private?: boolean;
	pi?: { extensions?: string[]; skills?: string[] };
};

test("package.json declares a pi manifest for this repo", () => {
	assert.equal(manifest.name, "my-agent-setup");
	assert.equal(manifest.private, true, "this repo is not published to npm");
	assert.ok(manifest.pi, "without a pi key the repo installs nothing");
	assert.ok((manifest.pi?.extensions?.length ?? 0) > 0);
	assert.ok((manifest.pi?.skills?.length ?? 0) > 0);
});

test("every path in the pi manifest exists", () => {
	for (const rel of [...(manifest.pi?.extensions ?? []), ...(manifest.pi?.skills ?? [])]) {
		assert.ok(existsSync(path.join(REPO_ROOT, rel)), `package.json lists a missing path: ${rel}`);
	}
});

test("every extension in .pi/extensions is listed in the manifest", () => {
	// Entry points only: a directory contributes its index.ts, and the rest of a
	// multi-file extension's directory is its internals. subagent/test/ is a test
	// suite that installs nothing.
	const entry = path.join(REPO_ROOT, ".pi/extensions");
	const expected: string[] = [];
	for (const name of readdirSync(entry)) {
		const full = path.join(entry, name);
		if (statSync(full).isDirectory()) {
			assert.ok(existsSync(path.join(full, "index.ts")), `${name}/ has no index.ts to install`);
			expected.push(`.pi/extensions/${name}/index.ts`);
		} else if (name.endsWith(".ts")) {
			expected.push(`.pi/extensions/${name}`);
		}
	}
	const listed = [...(manifest.pi?.extensions ?? [])].sort();
	assert.deepEqual(listed, expected.sort());
});

test("extension/skill counts quoted in prose match the manifest", () => {
	// The manifest is the only source of truth, but prose restates its counts —
	// README, AGENTS.md, and docs/harnesses.md all quote them — and prose does
	// not fail loudly when an extension is dropped: v3.1.0 removed /explore and
	// left "all 12 `pi` extensions" and "12 entry points" behind at HEAD. These
	// patterns cover every extension-count quotation those three files use, plus
	// the "N canonical Agent Skills" phrasing (checked by hand against the files;
	// a match with the wrong number fails naming the file and line). Bare skill
	// counts ("all 32 skills") are deliberately not matched: "skills" appears in
	// too many non-count contexts to quote safely. AGENTS.md's "8 user-invoked
	// entry points" is a skill fact, not an extension count, and the pattern
	// correctly ignores it.
	const extensionCount = manifest.pi?.extensions?.length ?? 0;
	const skillCount = manifest.pi?.skills?.length ?? 0;
	const patterns: Array<{ pattern: RegExp; what: string; expected: number }> = [
		{ pattern: /(\d+)\s*\*{0,2}\s*`?pi`?\s+extensions/g, what: "`pi` extensions", expected: extensionCount },
		{ pattern: /`pi`\s+extensions\s*\((\d+)\s+in/g, what: "`pi` extensions (N in …)", expected: extensionCount },
		{ pattern: /(\d+)\s*\*{0,2}\s*entry points/gi, what: "entry points", expected: extensionCount },
		{ pattern: /(\d+)\s*\*{0,2}\s*canonical\s+Agent\s+Skills/gi, what: "canonical Agent Skills", expected: skillCount },
	];
	for (const rel of ["README.md", "AGENTS.md", "docs/harnesses.md"]) {
		const lines = readFileSync(path.join(REPO_ROOT, rel), "utf8").split("\n");
		for (const [index, line] of lines.entries()) {
			for (const { pattern, what, expected } of patterns) {
				pattern.lastIndex = 0;
				for (const match of line.matchAll(pattern)) {
					assert.equal(
						Number(match[1]),
						expected,
						`${rel}:${index + 1} quotes "${match[0]}" — expected ${expected} (package.json's pi manifest is the source of truth)`,
					);
				}
			}
		}
	}
});

test("extension-load.test.ts's EXTENSIONS array matches the manifest", () => {
	// extension-load.test.ts hand-maintains its own copy of the extension list —
	// the same data as package.json's pi.extensions, two copies that nothing
	// tied together. If one gains an entry the other lacks, either the load test
	// silently skips an extension or it loads one the manifest no longer ships.
	// Compare both sides as repo-relative paths, normalizing the load list's
	// test-relative imports (e.g. `../../answer.ts`, `../index.ts`).
	const source = readFileSync(path.join(REPO_ROOT, ".pi/extensions/subagent/test/extension-load.test.ts"), "utf8");
	const block = source.match(/const EXTENSIONS = \[([\s\S]*?)\] as const/);
	assert.ok(block, "extension-load.test.ts no longer declares a `const EXTENSIONS = […] as const` array");
	const listed = [...block[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
	assert.ok(listed.length > 0, "found no entries inside extension-load.test.ts's EXTENSIONS array");
	const testDir = path.join(REPO_ROOT, ".pi/extensions/subagent/test");
	const loadList = listed.map((rel) => path.relative(REPO_ROOT, path.resolve(testDir, rel))).sort();
	const manifestList = [...(manifest.pi?.extensions ?? [])].sort();
	assert.deepEqual(
		loadList,
		manifestList,
		`extension-load.test.ts's EXTENSIONS array and package.json's pi.extensions disagree\n  load list only: ${loadList.filter((p) => !manifestList.includes(p)).join(", ") || "(none)"}\n  manifest only:  ${manifestList.filter((p) => !loadList.includes(p)).join(", ") || "(none)"}`,
	);
});

test("every skill in skills/ is listed in the manifest", () => {
	const skillsRoot = path.join(REPO_ROOT, "skills");
	const expected = readdirSync(skillsRoot)
		.filter((name) => statSync(path.join(skillsRoot, name)).isDirectory())
		.map((name) => `skills/${name}`)
		.sort();
	assert.deepEqual([...(manifest.pi?.skills ?? [])].sort(), expected);
});

test("DefaultResourceLoader discovers all 32 skills in package-free mode with no collisions", async (t) => {
	const tmpRoot = mkdtempSync(path.join(tmpdir(), "pi-package-free-skills-"));
	const agentDir = path.join(tmpRoot, "agent");
	const homeDir = path.join(tmpRoot, "home");
	mkdirSync(agentDir, { recursive: true });
	mkdirSync(homeDir, { recursive: true });

	const prevHome = process.env.HOME;
	const prevUserProfile = process.env.USERPROFILE;
	const restoreEnv = () => {
		if (prevHome === undefined) {
			delete process.env.HOME;
		} else {
			process.env.HOME = prevHome;
		}
		if (prevUserProfile === undefined) {
			delete process.env.USERPROFILE;
		} else {
			process.env.USERPROFILE = prevUserProfile;
		}
	};
	t.after(() => {
		restoreEnv();
		rmSync(tmpRoot, { recursive: true, force: true });
	});

	process.env.HOME = homeDir;
	process.env.USERPROFILE = homeDir;

	try {
		const loader = new DefaultResourceLoader({
			cwd: REPO_ROOT,
			agentDir,
			noExtensions: true,
			noPromptTemplates: true,
			noThemes: true,
			noContextFiles: true,
		});
		await loader.reload();

		const { skills, diagnostics } = loader.getSkills();
		const collisions = diagnostics.filter((d) => d.type === "collision");
		assert.deepEqual(collisions, []);

		const expectedNames = (manifest.pi?.skills ?? []).map((rel) => path.basename(rel)).sort();
		assert.equal(expectedNames.length, 32);
		assert.equal(skills.length, 32);
		assert.deepEqual(
			skills.map((skill) => skill.name).sort(),
			expectedNames,
		);
	} finally {
		restoreEnv();
	}
});
