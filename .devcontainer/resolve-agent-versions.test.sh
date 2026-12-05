#!/bin/sh
# Offline behaviour tests for resolve-agent-versions.sh. A fake npm keeps the
# suite independent of the registry's release schedule and of network
# availability: "latest" runs hit the fake (exercising the recorded query
# plumbing), while the exact-pin run leaves the fake failing, so any network
# call would fail the run and prove the pin went offline.
#
# One subject, pi-cli. The kit's own container installs no my-agent-setup
# package — the checkout mounted at /workspace IS the package — so that
# subject was removed from this resolver (spec R7, ticket 06); consumer repos
# that install the kit as a package keep it in their own copies.
set -eu

root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' 0 HUP INT TERM
mkdir -p "$tmp/repo/.devcontainer" "$tmp/bin"
cp "$root/.devcontainer/resolve-agent-versions.sh" "$tmp/repo/.devcontainer/resolve-agent-versions.sh"

resolver="$tmp/repo/.devcontainer/resolve-agent-versions.sh"

# Fake npm: dist-tags.latest for the pi CLI. "moved" answers 1.7.1 so a case
# can prove a failed run did not commit a fresh-but-partial record set.
cat > "$tmp/bin/npm" <<'EOF'
#!/bin/sh
case "${FAKE_NPM_MODE:-ok}" in
ok) printf '%s\n' 1.7.0 ;;
moved) printf '%s\n' 1.7.1 ;;
junk) printf '%s\n' undefined ;;
fail) exit 1 ;;
*) exit 2 ;;
esac
EOF

chmod +x "$tmp/bin/npm"

# Every run goes through run/resolved, so the fake and the record paths stay
# in one place. The mode defaults to healthy; a case overrides what it breaks.
npm_mode=ok

run() {
	PATH="$tmp/bin:$PATH" FAKE_NPM_MODE="$npm_mode" \
		sh "$resolver"
}

version() { printf '%s\n' "$1" > "$tmp/repo/.devcontainer/$2.version"; }
resolved() { cat "$tmp/repo/.devcontainer/$1.resolved"; }
all_latest() {
	version latest pi-cli
}

expect_fail() {
	if run >"$tmp/out" 2>"$tmp/err"; then
		echo "resolver unexpectedly accepted $1" >&2
		exit 1
	fi
}

# 1. "latest" resolves and records the subject, reporting the line.
all_latest
report=$(run)
printf '%s\n' "$report" | grep -q '^pi-cli: latest -> 1.7.0$' || {
	echo 'the pi CLI latest resolution was not reported' >&2
	exit 1
}
[ "$(resolved pi-cli)" = 1.7.0 ] || {
	echo 'pi-cli.resolved does not record the npm resolution' >&2
	exit 1
}

# 2. Exact pins stay offline and deterministic: every network tool is present
# but failing, so a single online call would fail the run.
version 1.7.0 pi-cli
npm_mode=fail
run >/dev/null
[ "$(resolved pi-cli)" = 1.7.0 ] || {
	echo 'an exact pi CLI pin did not stay offline and deterministic' >&2
	exit 1
}
npm_mode=ok

# 3. Idempotency: a second identical "latest" run rewrites byte-identical
# records, overwriting rather than appending.
all_latest
run >/dev/null
cp "$tmp/repo/.devcontainer/pi-cli.resolved" "$tmp/first-pi-cli"
run >/dev/null
cmp -s "$tmp/first-pi-cli" "$tmp/repo/.devcontainer/pi-cli.resolved" || {
	echo 'a re-run changed the pi-cli record' >&2
	exit 1
}

# 4. Invalid version-file values fail loudly, naming the offending file.
all_latest
version main pi-cli
expect_fail 'an arbitrary branch name as a pin'
grep -q 'pi-cli.version' "$tmp/err" || {
	echo 'the failure did not name the offending version file' >&2
	exit 1
}

all_latest
version v1.2.3 pi-cli
expect_fail 'a v-prefixed tag where a bare version is required'

all_latest
rm -f "$tmp/repo/.devcontainer/pi-cli.version"
expect_fail 'a missing version file'
grep -q 'pi-cli.version' "$tmp/err" || {
	echo 'the missing-file failure did not name the file' >&2
	exit 1
}

# 5. A failing "latest" run fails loudly on every registry failure mode, and
# leaves the previous record untouched: the resolution stages before it is
# committed, so a junk or unreachable registry cannot ship a half-updated
# record set.
all_latest
npm_mode=fail
expect_fail 'a failing npm registry query'
[ "$(resolved pi-cli)" = 1.7.0 ] || {
	echo 'a failed run clobbered the pi-cli record' >&2
	exit 1
}
npm_mode=junk
expect_fail 'a junk value from the npm registry'
[ "$(resolved pi-cli)" = 1.7.0 ] || {
	echo 'a junk resolution clobbered the pi-cli record' >&2
	exit 1
}
npm_mode=ok

# 6. No staging leftovers in any outcome.
if find "$tmp/repo/.devcontainer" -name '.resolve-agent-versions.tmp.*' | grep -q .; then
	echo 'resolver left a staging directory behind' >&2
	exit 1
fi

printf 'resolve-agent-versions: latest, exact, idempotency, invalid and failure cases passed\n'
