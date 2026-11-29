#!/bin/sh
# Offline behaviour tests for the postCreate Vibe seeding (seed-vibe.sh).
#
# The real scripts/install.sh runs against a fake repo and a fake HOME, with a
# stub 'vibe' on PATH standing in for the CLI (the same trick scripts/test.sh's
# --vibe cases use): the seeding must not try to install anything, and the
# stub keeps the suite offline and independent of PyPI. Everything else is the
# real code path postCreate runs.
#
# The cases pin the idempotency discipline postCreate relies on: the named
# volume survives rebuilds, so a re-run against an already-seeded volume must
# land byte-identical files and never clobber a choice made inside the
# container - a switched active_model stays, a trust entry added by hand
# stays, and a trust file edited out of the single-line form Vibe writes is
# warned about, not silently rewritten.
#
# Every case seeds a fresh HOME (fresh_home) except the idempotency case,
# which is the re-run: on Windows 'ln -s' deep-copies skills without the copy
# marker, so an installer re-run against populated skills exits non-zero on
# the "skipped" path (the platform limitation scripts/test.sh documents), and
# a fresh HOME keeps every other case on the first-run path that all
# platforms share.
set -eu

root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' 0 HUP INT TERM

repo="$tmp/repo"
home="$tmp/home"
vibe="$home/.vibe"
mkdir -p "$repo/scripts" "$repo/instructions" "$repo/vibe-plugin" "$home"

# A minimal but real repo: the REAL install.sh (so the seeded path is the one
# postCreate runs), the real routing snippet it embeds, two fabricated skills
# and a fingerprintable plugin manifest. install.sh resolves the repo from its
# own location, so the copy seeds from the fake checkout.
cp "$root/scripts/install.sh" "$repo/scripts/install.sh"
cp "$root/instructions/AGENTS.md" "$repo/instructions/AGENTS.md"
for name in alpha beta; do
	mkdir -p "$repo/skills/$name"
	printf -- '---\nname: %s\ndescription: "x"\n---\nbody\n' "$name" \
		> "$repo/skills/$name/SKILL.md"
done
printf '%s\n' '{"name": "my-agent-vibe"}' > "$repo/vibe-plugin/plugin.json"

# The stub CLI: present on PATH so install.sh --vibe skips its own uv/PyPI
# install (the container bakes the real CLI; the seeding must never need it).
bin="$tmp/bin"
mkdir -p "$bin"
printf '#!/bin/sh\nexit 0\n' > "$bin/vibe"
chmod +x "$bin/vibe"

fresh_home() {
	rm -rf "$home"
	mkdir -p "$home"
}

seed() {
	PATH="$bin:$PATH" HOME="$home" sh "$root/.devcontainer/seed-vibe.sh" "$repo" "$vibe"
}

# snapshot <file> / unchanged <file> - byte-identity across a re-run.
snapshot() { cp "$1" "$tmp/snap-$(basename "$1")"; }
unchanged() {
	cmp -s "$tmp/snap-$(basename "$1")" "$1" || {
		echo "a re-run changed $1" >&2
		exit 1
	}
}

# 1. A fresh volume seeds everything: the skills, the routing block, the
# plugin link, the parent default and trust for the workspace.
seed
[ -f "$home/.agents/skills/alpha/SKILL.md" ] || {
	echo 'the seeded skills do not resolve' >&2
	exit 1
}
[ -f "$home/.agents/skills/beta/SKILL.md" ] || {
	echo 'the seeded skills do not resolve' >&2
	exit 1
}
agents="$vibe/AGENTS.md"
[ -f "$agents" ] || { echo 'the routing snippet was not seeded' >&2; exit 1; }
[ "$(grep -cxF '<!-- agent-skills:begin -->' "$agents")" = "1" ] || {
	echo 'the routing block was not written exactly once' >&2
	exit 1
}
[ -f "$vibe/plugins/my-agent-vibe/plugin.json" ] || {
	echo 'the plugin was not seeded' >&2
	exit 1
}
[ "$(cat "$vibe/config.toml")" = 'active_model = "zai-glm-5-3"' ] || {
	echo 'config.toml was not seeded with the parent default' >&2
	exit 1
}
[ "$(cat "$vibe/trusted_folders.toml")" = 'trusted = ["/workspace"]
untrusted = []' ] || {
	echo 'trusted_folders.toml was not seeded with /workspace' >&2
	exit 1
}

# 2. Idempotency: a second run against the seeded volume lands byte-identical
# files - the discipline that makes postCreate safe on every rebuild.
for f in "$vibe/config.toml" "$vibe/trusted_folders.toml" "$agents"; do
	snapshot "$f"
done
case "$(uname -s)" in
MINGW* | MSYS* | CYGWIN*)
	# The installer exits non-zero on the deep-copied skills (see the header);
	# the snippet and plugin are still refreshed before that exit, and the
	# config and trust steps this suite pins are no-ops on a seeded volume.
	seed || true
	;;
*) seed ;;
esac
for f in "$vibe/config.toml" "$vibe/trusted_folders.toml" "$agents"; do
	unchanged "$f"
done

# 3. config.toml gains the parent default without clobbering: other keys and
# tables survive, and the key lands at the root - line one, before any table
# header, where a bare TOML key is a root key.
fresh_home
mkdir -p "$vibe"
printf 'theme = "auto"\n\n[session_logging]\nenabled = true\n' > "$vibe/config.toml"
seed
[ "$(head -n 1 "$vibe/config.toml")" = 'active_model = "zai-glm-5-3"' ] || {
	echo 'the parent default did not land as a root-level key' >&2
	exit 1
}
[ "$(grep -c '^[[:space:]]*active_model[[:space:]]*=' "$vibe/config.toml")" = "1" ] || {
	echo 'the seeded config does not hold exactly one active_model' >&2
	exit 1
}
grep -qxF 'theme = "auto"' "$vibe/config.toml" || {
	echo 'the seed clobbered an existing config key' >&2
	exit 1
}
grep -qxF '[session_logging]' "$vibe/config.toml" || {
	echo 'the seed clobbered an existing config table' >&2
	exit 1
}

# 4. An existing pin - a model switched inside the container - is a choice,
# not a gap: the seed must not touch it.
fresh_home
mkdir -p "$vibe"
printf 'active_model = "mistral-large-4-0"\ntheme = "auto"\n' > "$vibe/config.toml"
snapshot "$vibe/config.toml"
seed
unchanged "$vibe/config.toml"

# 5. Trust merges into the array Vibe itself writes: /workspace is added,
# every other entry and the untrusted list survive.
fresh_home
mkdir -p "$vibe"
printf 'trusted = ["/other"]\nuntrusted = ["/tmp"]\n' > "$vibe/trusted_folders.toml"
seed
[ "$(grep -E '^[[:space:]]*trusted[[:space:]]*=' "$vibe/trusted_folders.toml")" \
	= 'trusted = ["/workspace", "/other"]' ] || {
	echo 'the trust seed did not merge into the existing array' >&2
	exit 1
}
grep -qxF 'untrusted = ["/tmp"]' "$vibe/trusted_folders.toml" || {
	echo 'the trust seed clobbered the untrusted list' >&2
	exit 1
}

# 6. A volume that already trusts /workspace is left byte-identical.
fresh_home
mkdir -p "$vibe"
printf 'trusted = ["/workspace", "/a"]\nuntrusted = []\n' > "$vibe/trusted_folders.toml"
snapshot "$vibe/trusted_folders.toml"
seed
unchanged "$vibe/trusted_folders.toml"

# 7. A trust file edited away from the single-line form Vibe writes fails
# loudly - a warning, the file untouched, the seed still succeeding: trust is
# a convenience, and a sed that guessed wrong would corrupt a trust decision.
fresh_home
mkdir -p "$vibe"
printf 'trusted = [\n  "/a",\n]\nuntrusted = []\n' > "$vibe/trusted_folders.toml"
snapshot "$vibe/trusted_folders.toml"
seed 2>"$tmp/err"
grep -q 'by hand' "$tmp/err" || {
	echo 'a hand-edited trust file was not reported loudly' >&2
	exit 1
}
unchanged "$vibe/trusted_folders.toml"

# 8. A vibe dir that is not $HOME/.vibe is refused: install.sh --vibe seeds
# $HOME/.vibe, so seeding anywhere else would split the setup across two
# homes. The usage form fails the same way, and neither may write anything.
fresh_home
if PATH="$bin:$PATH" HOME="$home" sh "$root/.devcontainer/seed-vibe.sh" \
	"$repo" "$tmp/elsewhere" >"$tmp/out" 2>"$tmp/err"; then
	echo 'seed-vibe accepted a vibe dir that is not $HOME/.vibe' >&2
	exit 1
fi
grep -q 'not .HOME/.vibe' "$tmp/err" || {
	echo 'the diverged-dir failure did not name the two directories' >&2
	exit 1
}
if PATH="$bin:$PATH" HOME="$home" sh "$root/.devcontainer/seed-vibe.sh" \
	>"$tmp/out" 2>"$tmp/err"; then
	echo 'seed-vibe accepted a missing vibe-dir argument' >&2
	exit 1
fi
[ ! -e "$home/.vibe" ] || {
	echo 'the refused runs still seeded $HOME/.vibe' >&2
	exit 1
}

# 9. A plugin link left by a prior install layout is migrated, not refused:
# postCreate runs on every container create, and a named volume seeded by an
# older layout can carry a link through an absolute root that no longer points
# anywhere (/agent-setup-vibe, /opt/agent-setup-vibe,
# /opt/pi-packages/my-agent-setup-*). The end-to-end path this suite runs
# (seed-vibe.sh -> install.sh --vibe) must relink the plugin into the mounted
# checkout instead of failing the container create. The case hangs on a real
# dangling symlink, so Windows - where 'ln -s' deep-copies and cannot create
# one - skips it, like the symlink-dependent cases in scripts/test.sh.
case "$(uname -s)" in
MINGW* | MSYS* | CYGWIN*) ;;
*)
	fresh_home
	mkdir -p "$vibe/plugins"
	ln -s /opt/agent-setup-vibe/vibe-plugin "$vibe/plugins/my-agent-vibe"
	seed
	[ "$(readlink "$vibe/plugins/my-agent-vibe")" = "$repo/vibe-plugin" ] || {
		echo 'a stale-layout plugin link was not migrated to the checkout' >&2
		exit 1
	}
	[ -f "$vibe/plugins/my-agent-vibe/plugin.json" ] || {
		echo 'the migrated plugin link does not resolve' >&2
		exit 1
	}
	;;
esac

# 10. A failing install.sh aborts the seed: postCreate treats the skill set and
# plugin as required, and the config/trust steps must not run half-seeded
# behind an installer that died. A fresh home, so the absence assertions below
# are about this run, not the seeded volume the previous case left behind.
fresh_home
rm -rf "$repo/skills"
if seed >"$tmp/out" 2>"$tmp/err"; then
	echo 'seed-vibe unexpectedly ran past a failed installer' >&2
	exit 1
fi
[ ! -e "$vibe/config.toml" ] || {
	echo 'the seeding ran on past a failed installer' >&2
	exit 1
}

printf 'seed-vibe: fresh, idempotency, clobber-never, trust-merge, stale-link and failure cases passed\n'
