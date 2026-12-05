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

# --- self-consumer: the kit repo consumes its canonical blocks in place ------
# The kit's own .devcontainer holds no vendored copies — its postCreate runs
# .devcontainer/kit/<block>.sh directly — so the checker's self-consumer mode
# checks adoption (every canonical block consumed by postCreate.sh) instead of
# hashing copies against themselves.
kit_repo="$tmp/kit-repo"
mkdir -p "$kit_repo/.devcontainer/kit"
cp "$canon/block-a.sh" "$canon/block-b.sh" "$kit_repo/.devcontainer/kit/"
printf '#!/bin/sh\nbash .devcontainer/kit/block-a.sh\nbash .devcontainer/kit/block-b.sh\n' \
	>"$kit_repo/.devcontainer/postCreate.sh"
out="$(bash "$check" --canonical "$kit_repo/.devcontainer/kit" "$kit_repo")" ||
	fail "a fully-adopting self-consumer repo failed the check"
printf '%s\n' "$out" | grep -q "kit-repo.*block-a.sh.*ok" ||
	fail "a consumed canonical block was not reported ok for the self-consumer"
printf '%s\n' "$out" | grep -q "kit-repo.*block-b.sh.*ok" ||
	fail "a consumed canonical block was not reported ok for the self-consumer"
printf '%s\n' "$out" | grep -q "DRIFT" &&
	fail "the self-consumer mode invented drift"
echo "ok 4 - a self-consumer repo consuming every canonical block reports ok"

# Dropping a block's consumption from postCreate is reported missing, and
# --strict fails on it — the enforcement the kit's CI runs.
printf '#!/bin/sh\nbash .devcontainer/kit/block-a.sh\n' \
	>"$kit_repo/.devcontainer/postCreate.sh"
out="$(bash "$check" --canonical "$kit_repo/.devcontainer/kit" "$kit_repo")"
printf '%s\n' "$out" | grep -q "kit-repo.*block-b.sh.*missing" ||
	fail "an unconsumed canonical block was not reported missing for the self-consumer"
if bash "$check" --strict --canonical "$kit_repo/.devcontainer/kit" "$kit_repo" >/dev/null 2>&1; then
	fail "strict mode did not fail on an unconsumed canonical block"
fi
echo "ok 5 - strict mode fails a self-consumer repo that dropped a block"
