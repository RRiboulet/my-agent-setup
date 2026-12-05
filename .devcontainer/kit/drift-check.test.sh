#!/bin/sh
# Offline tests for drift-check.sh, the report-only drift checker
# (spec 2026-12-05-devcontainer-rebuild-hardening.md, R4/D4). Fixture
# directories only: no consumer repos, no network.
#
# The contract the tests pin:
#   - each canonical file is compared against the consumer's vendored copy at
#     <repo>/.devcontainer/<basename> — never anything else,
#   - a mismatch NAMES the repo and the canonical file,
#   - a missing vendored copy is reported as not adopted, not a mismatch,
#   - report mode exits 0 even with drift (nothing is enforced yet); --strict
#     exits 1 on mismatch or missing, for the day enforcement lands.
set -eu

root=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
check="$root/drift-check.sh"

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' 0 HUP INT TERM

fail() {
	echo "FAIL: $*" >&2
	exit 1
}

# --- fixtures ----------------------------------------------------------------
canon="$tmp/canonical"
mkdir -p "$canon"
printf '#!/bin/sh\ncanonical v1\n' >"$canon/block-a.sh"
printf '#!/bin/sh\ncanonical b1\n' >"$canon/block-b.sh"

ok="$tmp/repo-ok"
drift="$tmp/repo-drift"
missing="$tmp/repo-missing"
for repo in "$ok" "$drift" "$missing"; do
	mkdir -p "$repo/.devcontainer"
done
cp "$canon/block-a.sh" "$ok/.devcontainer/block-a.sh"
cp "$canon/block-b.sh" "$ok/.devcontainer/block-b.sh"
printf '#!/bin/sh\ncanonical v2 DRIFTED\n' >"$drift/.devcontainer/block-a.sh"
# repo-missing vendors nothing

# --- 1. a match is reported as matching --------------------------------------
out="$(bash "$check" --canonical "$canon" "$ok")" || fail "drift-check failed on a matching repo"
printf '%s\n' "$out" | grep -q "repo-ok.*block-a.sh.*ok" || fail "a match was not reported as ok"
echo "ok 1 - a byte-identical vendored copy reports ok"

# --- 2. a mismatch names the repo and the canonical file ---------------------
out="$(bash "$check" --canonical "$canon" "$drift")"
printf '%s\n' "$out" | grep -q "repo-drift" || fail "a mismatch did not name the repo"
printf '%s\n' "$out" | grep -q "block-a.sh" || fail "a mismatch did not name the canonical file"
printf '%s\n' "$out" | grep -q "DRIFT" || fail "a mismatch was not reported as drifted"
echo "ok 2 - a mismatch names the repo and the canonical file"

# --- 3. a missing vendored copy is reported, not a mismatch -------------------
out="$(bash "$check" --canonical "$canon" "$missing")"
printf '%s\n' "$out" | grep -q "repo-missing.*missing" || fail "a missing copy was not named"
printf '%s\n' "$out" | grep -q "repo-missing.*block-b.sh" || fail "the missing report did not name the canonical file"
printf '%s\n' "$out" | grep -q "DRIFT" && fail "a missing copy was reported as drifted"
echo "ok 3 - a missing vendored copy reports missing, not drifted"

# --- 4. report mode exits 0 even with drift ----------------------------------
bash "$check" --canonical "$canon" "$ok" "$drift" "$missing" >/dev/null 2>&1 || {
	fail "report mode exited non-zero while drift exists"
}
echo "ok 4 - report mode exits 0 with drift present (nothing enforced yet)"

# --- 5. --strict exits 1 on mismatch or missing, 0 when all match ------------
bash "$check" --strict --canonical "$canon" "$ok" "$drift" "$missing" >/dev/null 2>&1 && {
	fail "strict mode accepted drift"
}
bash "$check" --strict --canonical "$canon" "$ok" >/dev/null 2>&1 || {
	fail "strict mode failed an all-matching set"
}
echo "ok 5 - strict mode fails on drift and passes when every copy matches"

# --- 6. a vendored copy that is not a regular file is reported ---------------
weird="$tmp/repo-weird"
mkdir -p "$weird/.devcontainer"
ln -s /nowhere "$weird/.devcontainer/block-a.sh"
out="$(bash "$check" --canonical "$canon" "$weird")"
printf '%s\n' "$out" | grep -q "repo-weird" || fail "a symlink vendored copy was not named"
echo "ok 6 - a non-regular vendored copy is reported"

# --- 7. an unknown repo path fails loudly ------------------------------------
if bash "$check" --canonical "$canon" "$tmp/no-such-repo" >/dev/null 2>"$tmp/err"; then
	fail "an unknown repo path was accepted"
fi
printf '%s' "$(cat "$tmp/err")" | grep -q "no-such-repo" || {
	fail "an unknown repo path was not named in the error"
}
echo "ok 7 - an unknown repo path fails loudly naming it"

printf 'drift-check: all tests passed\n'
