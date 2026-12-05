#!/bin/sh
# Offline tests for `devc verify`, at the only seam that matters for a CLI: the
# command line. Real fixture repos in a temp directory, a fake `docker` on PATH
# where a container is needed, and the real kit checkout (this repo) for the
# baked-clone assertion checks. No daemon, no build, no network.
#
# The contract the suite pins:
#   - `devc verify <name|path>` runs the repo's offline version gates (a
#     wrapper checker when one exists, else the assert-agent-version-record.sh
#     loop) and reports each gate's outcome;
#   - a running container adds the installed pi version and kit tag, checked
#     against the checkout's records and the Dockerfile's baked-kit assertions;
#   - a missing or unreachable docker is a warning, not a failure: the
#     host-side gates still run;
#   - a drifted gate exits non-zero with a message naming the fix;
#   - verify is read-only: no lock file, no config stamp, nothing written.
set -eu

root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
devc="$root/bin/devc"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' 0 HUP INT TERM

# devc derives its config and state from XDG_*; pointing both into the temp
# dir isolates the real ~/.config/devc (roots seeding) and lets the read-only
# test assert on the state dir directly.
export XDG_CONFIG_HOME="$tmp/config"
export XDG_STATE_HOME="$tmp/state"
export NO_COLOR=1
# The fake docker maps the container's baked-kit path onto this checkout, the
# kit the running devc ships from.
export KIT_ROOT="$root"

passed=0
fail() {
	printf 'FAIL: %s\n' "$*" >&2
	exit 1
}
ok() {
	passed=$((passed + 1))
	printf 'ok %d - %s\n' "$passed" "$*"
}

# mkrepo <name> - a minimal project: a .devcontainer/devcontainer.json is all
# `has_devcontainer` requires, and an absolute path skips the roots lookup.
mkrepo() {
	mkdir -p "$tmp/$1/.devcontainer"
	: >"$tmp/$1/.devcontainer/devcontainer.json"
}

# with_gate <name> - give a fixture the real assert-agent-version-record.sh so
# the gate loop runs against its version/record files.
with_gate() {
	cp "$root/.devcontainer/assert-agent-version-record.sh" "$tmp/$1/.devcontainer/"
}

run_verify() { # <repo-path>; stdout+stderr into tmp/out and tmp/err
	set +e
	bash "$devc" verify "$1" >"$tmp/out" 2>"$tmp/err"
	rc=$?
	set -e
}

run_up() { # <repo-path>; stdout+stderr into tmp/out and tmp/err
	set +e
	bash "$devc" up "$1" >"$tmp/out" 2>"$tmp/err"
	rc=$?
	set -e
}

run_doctor() { # <repo-path>; stdout+stderr into tmp/out and tmp/err
	set +e
	bash "$devc" doctor "$1" >"$tmp/out" 2>"$tmp/err"
	rc=$?
	set -e
}

expect_ok() {
	run_verify "$1"
	[ "$rc" -eq 0 ] || {
		echo "devc exited $rc, expected 0:" >&2
		sed 's/^/  out: /' "$tmp/out" >&2
		sed 's/^/  err: /' "$tmp/err" >&2
		exit 1
	}
}

expect_fail() {
	run_verify "$1"
	[ "$rc" -ne 0 ] || {
		echo "verify exited 0, expected failure: $2" >&2
		sed 's/^/  out: /' "$tmp/out" >&2
		sed 's/^/  err: /' "$tmp/err" >&2
		exit 1
	}
}

want_in_out() {
	grep -q "$1" "$tmp/out" "$tmp/err" || {
		echo "verify output did not name '$1' ($2)" >&2
		sed 's/^/  out: /' "$tmp/out" >&2
		sed 's/^/  err: /' "$tmp/err" >&2
		exit 1
	}
}

# --- shims -------------------------------------------------------------------

# A `docker` that answers as if a container is running for any project. The
# container's `test -e` on a baked-kit path is answered by testing the same
# path inside this checkout, so the fixture's assertions can be made to pass
# or fail without a daemon.
shim_running="$tmp/shim-running"
mkdir -p "$shim_running"
{
	printf '#!/bin/sh\n'
	printf 'case "$1" in\n'
	printf '  info) exit 0 ;;\n'
	printf '  ps) echo fake-container-id; exit 0 ;;\n'
	printf '  exec)\n'
	printf '    shift 2\n'
	printf '    cmd="$*"\n'
	printf '    case "$cmd" in\n'
	printf '      *"pi --version"*) printf "%%s\\n" "${DEVC_TEST_PI_VERSION:-1.7.0}"; exit 0 ;;\n'
	printf '      *".my-agent-setup-tag"*|*".pi-agent-setup-tag"*) printf "%%s\\n" "${DEVC_TEST_KIT_TAG:-v2.3.0}"; exit 0 ;;\n'
	printf '      test)\n'
	printf '        p="$3"\n'
	printf '        case "$p" in\n'
	printf '          /opt/pi-packages/my-agent-setup/*) p="${KIT_ROOT}${p#/opt/pi-packages/my-agent-setup}" ;;\n'
	printf '        esac\n'
	printf '        if [ -e "$p" ]; then exit 0; else exit 1; fi ;;\n'
	printf '    esac\n'
	printf '    exit 0 ;;\n'
	printf 'esac\n'
	printf 'exit 1\n'
} >"$shim_running/docker"
chmod +x "$shim_running/docker"

# A `docker` that cannot be reached at all: `docker info` fails, so verify
# must degrade to a warning, not die.
shim_off="$tmp/shim-off"
mkdir -p "$shim_off"
printf '#!/bin/sh\nexit 1\n' >"$shim_off/docker"
chmod +x "$shim_off/docker"

# --- 1. the usage block documents the subcommand -----------------------------
bash "$devc" help 2>"$tmp/err" | grep -Fq 'devc verify' ||
	fail "help does not document 'devc verify'"
ok "help documents devc verify"

# --- 2. no argument fails with the subcommand's usage ------------------------
set +e
bash "$devc" verify 2>"$tmp/err"
rc=$?
set -e
[ "$rc" -ne 0 ] || fail "verify with no argument exited 0"
grep -q 'usage: devc verify' "$tmp/err" || fail "no-argument verify did not print its usage"
ok "verify without an argument prints its usage"

# --- 3. healthy fixture, container running: versions reported ----------------
# A "latest" policy may differ from its record; the gate loop passes, the
# fake container reports pi 1.7.0 and kit v2.3.0, and the pi record matches
# what the container runs.
mkrepo healthy
with_gate healthy
printf 'latest\n' >"$tmp/healthy/.devcontainer/pi-cli.version"
printf '1.7.0\n' >"$tmp/healthy/.devcontainer/pi-cli.resolved"
DEVC_TEST_PI_VERSION=1.7.0 DEVC_TEST_KIT_TAG=v2.3.0 PATH="$shim_running:$PATH" \
	expect_ok "$tmp/healthy"
grep -q '1\.7\.0' "$tmp/out" || fail "healthy verify did not print the installed pi version"
grep -q 'v2\.3\.0' "$tmp/out" || fail "healthy verify did not print the installed kit tag"
ok "healthy repo with a running container exits 0 and prints installed versions"

# --- 4. no container running: host gates still run, warning not failure ------
if command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; then
	expect_ok "$tmp/healthy"
	grep -q 'no running container' "$tmp/err" ||
		fail "missing container was not reported as a warning"
	ok "no container running: exit 0 with a warning"
else
	echo "not - docker unavailable; skipped the live no-container case"
fi

# --- 5. docker unreachable: degrade to a warning, host gates still run -------
PATH="$shim_off:$PATH" expect_ok "$tmp/healthy"
grep -qi 'docker' "$tmp/err" || fail "unreachable docker was not mentioned"
ok "unreachable docker: exit 0, container checks skipped with a warning"

# --- 6. a drifted exact pin fails, naming the subject and both values --------
mkrepo drift
with_gate drift
printf '1.7.1\n' >"$tmp/drift/.devcontainer/pi-cli.version"
printf '1.7.0\n' >"$tmp/drift/.devcontainer/pi-cli.resolved"
PATH="$shim_off:$PATH" expect_fail "$tmp/drift" 'a drifted exact pin'
want_in_out 'pi-cli' 'the drifted subject'
want_in_out '1\.7\.1' 'the policy value'
ok "a drifted exact pin fails naming the subject and both values"

# --- 7. a missing record fails, naming the file and the fix ------------------
mkrepo unresolved
with_gate unresolved
printf 'latest\n' >"$tmp/unresolved/.devcontainer/pi-cli.version"
PATH="$shim_off:$PATH" expect_fail "$tmp/unresolved" 'a missing record'
want_in_out 'pi-cli.resolved' 'the missing record'
want_in_out 'devc up' 'the fix that resolves it'
ok "a missing record fails naming the file and pointing at 'devc up'"

# --- 8. a failing wrapper checker fails the run ------------------------------
mkrepo wrapper
cat >"$tmp/wrapper/.devcontainer/check-agent-versions.sh" <<'EOF'
#!/bin/sh
printf 'agent-versions: postCreate disagrees with the Dockerfile\n' >&2
exit 1
EOF
PATH="$shim_off:$PATH" expect_fail "$tmp/wrapper" 'a failing wrapper gate'
want_in_out 'postCreate disagrees' 'the gate’s own drift message'
ok "a failing wrapper checker fails the run with its own message"

# --- 9. kit-assertion drift: policy latest, kit no longer ships the path -----
# The kit checkout hosting this devc ships package.json but not
# vibe-plugin/plugin.json; a Dockerfile asserting the latter under a
# 'latest' kit policy will die at that assertion on the next rebuild.
mkrepo vibedrift
with_gate vibedrift
printf 'latest\n' >"$tmp/vibedrift/.devcontainer/my-agent-setup.version"
printf 'v2.3.0\n' >"$tmp/vibedrift/.devcontainer/my-agent-setup.resolved"
printf 'latest\n' >"$tmp/vibedrift/.devcontainer/pi-cli.version"
printf '1.7.0\n' >"$tmp/vibedrift/.devcontainer/pi-cli.resolved"
cat >"$tmp/vibedrift/.devcontainer/Dockerfile" <<'EOF'
FROM scratch
RUN test -f /opt/pi-packages/my-agent-setup/package.json \
    && test -f /opt/pi-packages/my-agent-setup/vibe-plugin/plugin.json \
    && printf '%s\n' "${setup_tag}" > "/opt/pi-packages/my-agent-setup/.my-agent-setup-tag"
EOF
PATH="$shim_off:$PATH" expect_fail "$tmp/vibedrift" 'kit-assertion drift'
want_in_out 'vibe-plugin/plugin\.json' 'the asserted path the kit dropped'
want_in_out 'pin my-agent-setup\.version' 'the fix'
ok "Dockerfile asserting a dropped kit path fails, naming the path and the fix"

# --- 10. the same assertion under an exact kit pin is not a failure ----------
# An exact pin installs the release the assertion was written for; the kit
# checkout (this repo, at its current tag) is not what the build will clone.
mkrepo vibepinned
with_gate vibepinned
printf 'v2.3.0\n' >"$tmp/vibepinned/.devcontainer/my-agent-setup.version"
printf 'v2.3.0\n' >"$tmp/vibepinned/.devcontainer/my-agent-setup.resolved"
printf 'latest\n' >"$tmp/vibepinned/.devcontainer/pi-cli.version"
printf '1.7.0\n' >"$tmp/vibepinned/.devcontainer/pi-cli.resolved"
cp "$tmp/vibedrift/.devcontainer/Dockerfile" "$tmp/vibepinned/.devcontainer/Dockerfile"
PATH="$shim_off:$PATH" expect_ok "$tmp/vibepinned"
ok "an exact kit pin keeps a legacy assertion healthy"

# --- 11. an assertion the kit still ships passes ------------------------------
mkrepo kitok
with_gate kitok
printf 'latest\n' >"$tmp/kitok/.devcontainer/my-agent-setup.version"
printf 'v3.1.0\n' >"$tmp/kitok/.devcontainer/my-agent-setup.resolved"
printf 'latest\n' >"$tmp/kitok/.devcontainer/pi-cli.version"
printf '1.7.0\n' >"$tmp/kitok/.devcontainer/pi-cli.resolved"
cat >"$tmp/kitok/.devcontainer/Dockerfile" <<'EOF'
FROM scratch
RUN test -f /opt/pi-packages/my-agent-setup/package.json \
    && test -f /opt/pi-packages/my-agent-setup/scripts/install.sh
EOF
PATH="$shim_off:$PATH" expect_ok "$tmp/kitok"
ok "an assertion on a path the kit still ships passes"

# --- 12. the running container must satisfy the asserted paths ---------------
# Exact kit pin, so the host-side kit check is skipped: the failure below can
# only come from the container's own baked clone. The shim answers the
# container's `test -e` from this checkout, which does not ship vibe-plugin.
DEVC_TEST_KIT_TAG=v2.3.0 PATH="$shim_running:$PATH" \
	expect_fail "$tmp/vibedrift" 'container missing an asserted kit path'
want_in_out 'vibe-plugin/plugin\.json' 'the path missing in the container'
ok "a running container whose baked clone lacks an asserted path fails"

# --- 13. installed pi below an exact pin fails, naming the rebuild fix -------
mkrepo stale
with_gate stale
printf '1.8.0\n' >"$tmp/stale/.devcontainer/pi-cli.version"
printf '1.8.0\n' >"$tmp/stale/.devcontainer/pi-cli.resolved"
DEVC_TEST_PI_VERSION=1.7.0 PATH="$shim_running:$PATH" \
	expect_fail "$tmp/stale" 'container pi behind the exact pin'
want_in_out 'rebuild' 'the fix'
ok "a container running an older pi than the exact pin fails, naming 'devc rebuild'"

# --- 14. verify is read-only: no lock, no config stamp ------------------------
[ -z "$(find "$tmp/state" \( -name '*.lock' -o -name '*.cfgsha' \) -print 2>/dev/null)" ] ||
	fail "verify wrote a lock or a config stamp"
ok "verify writes no lock and no config stamp"

# --- 15. an edit to the canonical library stales the kit's own stamp ---------
# The kit repo consumes its canonical library directly (.devcontainer/kit/),
# which the config stamp's `.devcontainer` maxdepth-1 walk does not see. A
# library edit must therefore move the stamp — otherwise the kit's own
# container keeps running a postCreate that no longer matches the library
# (spec D4 stamp constraint; ticket 06). The seam is `devc up` (writes the
# stamp) plus `devc doctor` (reports a moved stamp as stale) with shims: no
# daemon, no build.
shim_up="$tmp/shim-up"
mkdir -p "$shim_up"
{
	printf '#!/bin/sh\n'
	printf 'case "$1" in\n'
	printf '  info) exit 0 ;;\n'
	printf '  ps) case "$2" in -q) echo fake-container-id ;; esac; exit 0 ;;\n'
	printf 'esac\n'
	printf 'exit 0\n'
} >"$shim_up/docker"
chmod +x "$shim_up/docker"
{
	printf '#!/bin/sh\n'
	printf 'case "$1" in\n'
	printf '  --version) echo 0.90.0 ;;\n'
	printf '  exec) case "$*" in *" true"*) exit 0 ;; *" id -u"*) id -u ;; *) exit 0 ;; esac ;;\n'
	printf '  up) exit 0 ;;\n'
	printf 'esac\n'
	printf 'exit 0\n'
} >"$shim_up/devcontainer"
chmod +x "$shim_up/devcontainer"

mkrepo kitlib
mkdir -p "$tmp/kitlib/.devcontainer/kit"
printf '#!/usr/bin/env bash\n# canonical block, first edition\n' \
	>"$tmp/kitlib/.devcontainer/kit/merge-theme.sh"
PATH="$shim_up:$PATH" run_up "$tmp/kitlib"
[ "$rc" -eq 0 ] || {
	echo "devc up exited $rc, expected 0:" >&2
	sed 's/^/  out: /' "$tmp/out" >&2
	sed 's/^/  err: /' "$tmp/err" >&2
	exit 1
}
stamp=$(find "$tmp/state" -name '*.cfgsha' -print -quit)
[ -n "$stamp" ] || fail "devc up did not write a config stamp"
[ "$(find "$tmp/state" -name '*.cfgsha')" = "$stamp" ] ||
	fail "devc up wrote more than one stamp"

# No edit, no staleness: the same config hashes identically.
if PATH="$shim_up:$PATH" run_doctor "$tmp/kitlib" && grep -q 'stale' "$tmp/out" "$tmp/err"; then
	fail "an unchanged config was reported stale"
fi
ok "an unchanged config is not reported stale"

# Editing a canonical library block moves the hash: doctor must call it stale.
printf '%s\n' '# canonical block, second edition' >>"$tmp/kitlib/.devcontainer/kit/merge-theme.sh"
PATH="$shim_up:$PATH" run_doctor "$tmp/kitlib"
grep -q 'stale' "$tmp/out" "$tmp/err" ||
	fail "a canonical library edit did not stale the config stamp"
ok "a canonical library edit stales the kit's own container"

# Library metadata never runs inside the container, so it must not move the
# stamp either: refreshing the stamp, then editing a test file, stays current.
PATH="$shim_up:$PATH" run_up "$tmp/kitlib"
[ "$rc" -eq 0 ] || fail "the stamp-refreshing devc up exited $rc"
stamp2=$(find "$tmp/state" -name '*.cfgsha' -print -quit)
printf '%s\n' '# a test edit' >>"$tmp/kitlib/.devcontainer/kit/merge-theme.test.sh"
if PATH="$shim_up:$PATH" run_doctor "$tmp/kitlib" && grep -q 'stale' "$tmp/out" "$tmp/err"; then
	fail "a kit test-file edit was reported stale"
fi
ok "a kit test-file edit does not stale the container"

# --- 18. a Dockerfile with no baked-kit assertions must not kill verify ------
# The kit's own repo is this shape: ticket 06 removed the baked clone (the
# checkout is the package), so its Dockerfile has zero
# `test -f /opt/pi-packages/my-agent-setup/...` lines. kit_clone_assertions'
# grep then exits 1 on no match, and under bin/devc's `set -euo pipefail` that
# exit code killed the whole verify run right after the gate line, silently
# (observed 2026-… by the ticket-08 sweep). No match is a valid answer: empty
# output, not a crash.
mkrepo noassertions
with_gate noassertions
printf 'latest\n' >"$tmp/noassertions/.devcontainer/my-agent-setup.version"
printf 'v3.1.0\n' >"$tmp/noassertions/.devcontainer/my-agent-setup.resolved"
printf 'latest\n' >"$tmp/noassertions/.devcontainer/pi-cli.version"
printf '1.7.0\n' >"$tmp/noassertions/.devcontainer/pi-cli.resolved"
printf 'FROM scratch\nRUN echo no baked-kit assertions here\n' \
    >"$tmp/noassertions/.devcontainer/Dockerfile"
PATH="$shim_off:$PATH" expect_ok "$tmp/noassertions"
ok "a Dockerfile with no baked-kit assertions verifies healthy (kit-repo shape)"

printf 'devc verify: all %d checks passed\n' "$passed"
