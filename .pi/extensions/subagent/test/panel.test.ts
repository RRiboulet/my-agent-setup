// Unit tests for the btw panel builders.
//
// Risk covered: `btw/panel.ts` is the pure surface of the btw popup — the argv,
// the nested attach command, the quoting and the tmux-format title. The tmux
// popup and the live pane need a terminal, so these tests pin the parts that
// can be checked deterministically: the exact argv tmux receives, that the
// nested command unsets both TMUX variables, and that a quote in a socket or
// session cannot escape its shell word.

import assert from "node:assert/strict";
import { test } from "node:test";

import { buildAttachCommand, buildEscapeBindArgs, buildPanelLaunch, buildPopupCommand } from "../../btw/panel.ts";

const SOCKET = "/home/x/.pi/agent/tmux-subagents.sock";
const RUN_ID = "1a2b3c4d-0000-4000-8000-000000000000";
const SESSION = `pi-agent-${RUN_ID}`;

function launch(overrides: Partial<Parameters<typeof buildPanelLaunch>[0]> = {}) {
	return buildPanelLaunch({
		outerSocket: "/tmp/outer.sock",
		pane: "%3",
		client: "/dev/pts/7",
		socket: SOCKET,
		session: SESSION,
		runId: RUN_ID,
		...overrides,
	});
}

/** The value passed to `-T`, computed once from a single launch. */
function titleOf(runId: string, titlePrefix?: string, titleSuffix?: string): string {
	const args = launch({ runId, titlePrefix, titleSuffix }).args;
	return args[args.indexOf("-T") + 1] as string;
}

test("the Escape binding is a root-table bind on the subagent server", () => {
	assert.deepEqual(buildEscapeBindArgs(SOCKET), ["-S", SOCKET, "bind", "-n", "Escape", "detach-client"]);
});

test("the nested attach command unsets TMUX and TMUX_PANE and quotes its targets", () => {
	assert.equal(
		buildAttachCommand(SOCKET, SESSION),
		`env -u TMUX -u TMUX_PANE tmux -S '${SOCKET}' attach -t '${SESSION}'`,
	);
});

test("a socket or session with a space or a quote stays one shell word", () => {
	const command = buildAttachCommand("/tmp/my dir/it's.sock", "pi-agent-x'y");
	assert.equal(
		command,
		`env -u TMUX -u TMUX_PANE tmux -S '/tmp/my dir/it'"'"'s.sock' attach -t 'pi-agent-x'"'"'y'`,
	);
});

test("the popup command attaches, then unbinds Escape so the binding cannot outlive it", () => {
	const command = buildPopupCommand(SOCKET, SESSION);
	assert.ok(command.startsWith(buildAttachCommand(SOCKET, SESSION)), "attach comes first");
	assert.ok(command.endsWith(`tmux -S '${SOCKET}' unbind -n Escape`), "the root binding is removed on exit");
});

test("the popup launch is the exact tmux argv, with the popup command as one element", () => {
	const result = launch();
	assert.equal(result.command, "tmux");
	assert.deepEqual(result.args, [
		"-S",
		"/tmp/outer.sock",
		"display-popup",
		"-E",
		"-c",
		"/dev/pts/7",
		"-t",
		"%3",
		"-w",
		"90%",
		"-h",
		"90%",
		"-T",
		"subagent 1a2b3c4d",
		buildPopupCommand(SOCKET, SESSION),
	]);
});

test("the title is the run id's first 8 characters", () => {
	assert.equal(titleOf(RUN_ID), "subagent 1a2b3c4d");
	assert.equal(titleOf("abcdefgh-rest"), "subagent abcdefgh");
});

test("a title prefix names the owning extension", () => {
	assert.equal(titleOf(RUN_ID, "btw"), "btw 1a2b3c4d");
	assert.equal(titleOf("abcdefgh-rest", "btw"), "btw abcdefgh");
});

test("a blank title prefix falls back to the default", () => {
	assert.equal(titleOf(RUN_ID, ""), "subagent 1a2b3c4d");
	assert.equal(titleOf(RUN_ID, "  "), "subagent 1a2b3c4d");
	assert.equal(titleOf(RUN_ID, " btw "), "btw 1a2b3c4d");
});

test("a title suffix is appended after the run id", () => {
	assert.equal(titleOf(RUN_ID, "btw", "why does the cache matter?"), "btw 1a2b3c4d why does the cache matter?");
	assert.equal(titleOf(RUN_ID, undefined, "why?"), "subagent 1a2b3c4d why?");
});

test("a title suffix is sanitized: one line, no '#', truncated", () => {
	assert.equal(titleOf(RUN_ID, "btw", "line one\nline two"), "btw 1a2b3c4d line one line two");
	assert.equal(titleOf(RUN_ID, "btw", "why #72 matters"), "btw 1a2b3c4d why 72 matters");
	assert.equal(titleOf(RUN_ID, "btw", "why # matters"), "btw 1a2b3c4d why matters", "the gap left by '#' collapses");
	assert.equal(titleOf(RUN_ID, "btw", "one\u2028two\u2029three"), "btw 1a2b3c4d one two three");
	assert.equal(titleOf(RUN_ID, "btw", "  padded  "), "btw 1a2b3c4d padded");
	assert.equal(titleOf(RUN_ID, "btw", "a\x1b[31mb\x7fc\x9bd"), "btw 1a2b3c4d a[31mbcd", "control characters are dropped");
	const truncated = titleOf(RUN_ID, "btw", "this question is definitely longer than forty characters");
	assert.equal(truncated, "btw 1a2b3c4d this question is definitely longer than…");
});

test("a blank title suffix composes no suffix", () => {
	assert.equal(titleOf(RUN_ID, "btw", ""), "btw 1a2b3c4d");
	assert.equal(titleOf(RUN_ID, "btw", "  \n "), "btw 1a2b3c4d");
});

test("a title suffix truncates at 40 code points, never mid-surrogate", () => {
	const forty = "x".repeat(40);
	assert.equal(titleOf(RUN_ID, "btw", forty), `btw 1a2b3c4d ${forty}`, "exactly 40 is kept whole");
	assert.equal(titleOf(RUN_ID, "btw", "x".repeat(41)), `btw 1a2b3c4d ${"x".repeat(39)}…`);
	assert.equal(
		titleOf(RUN_ID, "btw", `${"x".repeat(38)}😀tail`),
		`btw 1a2b3c4d ${"x".repeat(38)}😀…`,
		"an astral character at the boundary is kept, not cut in half",
	);
});

test("a '#' in the prefix is refused like one in the run id", () => {
	assert.throws(() => titleOf(RUN_ID, "#btw"), TypeError);
});

test("a run id containing '#' is refused, without echoing the run id", () => {
	for (const runId of ["#abcdefg-rest", "ab#defgh", "#S-0000-#()"]) {
		assert.throws(
			() => titleOf(runId),
			(error: unknown) =>
				error instanceof TypeError && !error.message.includes(runId) && !error.message.includes(runId.slice(0, 8)),
			`runId ${JSON.stringify(runId)} must be refused without echoing it`,
		);
	}
});

test("no '#' can reach the -T format slot", () => {
	for (const runId of [RUN_ID, "abcdefgh-rest", "01234567", "#abcdefg", "ab#defgh", "#######x"]) {
		for (const titlePrefix of [undefined, "subagent", "btw", "#btw", "bt#w", "###", " btw "]) {
			for (const titleSuffix of [undefined, "why #72 matters", "#(id)", "####", "C# vs F#"]) {
				let title: string;
				try {
					title = titleOf(runId, titlePrefix, titleSuffix);
				} catch {
					continue; // refused, so nothing reached -T
				}
				assert.ok(!title.includes("#"), `title ${JSON.stringify(title)} must not contain '#'`);
			}
		}
	}
});

// ---- openSubagentPanel guards (local patch 17) ----
//
// Risk covered: each guard prevents a silent or confusing failure (a popup over
// a run that is gone, over a queued run with no pane, with no attached client to
// draw over, or one that flashes open and closes because the session died). The
// tests drive the real `openSubagentPanel` through its dependency seam; the
