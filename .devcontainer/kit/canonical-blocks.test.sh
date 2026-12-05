#!/bin/sh
# Offline tests for the canonical shared blocks (theme merge, trust merge,
# zsh/Powerlevel10k seeding) in a scratch HOME. No pi, no gh, no network.
#
# TDD note: these scripts are byte-faithful copies of blocks the consumer
# repos already exercise in their own postCreate paths; the tests here pin the
# contract the canonical copies must keep (merge-never-replace, atomic rename,
# zshrc lines appended exactly once).
set -eu

root=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' 0 HUP INT TERM

fail() {
	echo "FAIL: $*" >&2
	exit 1
}

# --- fixtures ----------------------------------------------------------------
agent="$tmp/home/.pi/agent"
repo_dev="$tmp/repo/.devcontainer"
mkdir -p "$agent" "$repo_dev/shell" "$repo_dev/pi/themes"
printf '%s\n' '{"theme":"kokomi-theme"}' >"$repo_dev/pi/themes/kokomi-theme.json"
cp "$root/seed-zsh-p10k.sh" "$repo_dev/"
printf '%s\n' '# p10k config' >"$repo_dev/shell/p10k.zsh"
printf '%s\n' '# tmux config' >"$repo_dev/shell/tmux.conf"
printf '%s\n' '# aliases' >"$tmp/home/.aliases.zsh"
mkdir -p "$tmp/home/powerlevel10k"
printf '%s\n' '# p10k theme' >"$tmp/home/powerlevel10k/powerlevel10k.zsh-theme"

# --- 1. theme merge selects the theme WITHOUT clobbering the rest ------------
printf '%s\n' '{"theme":"old-theme","packages":["/opt/pi-packages/my-agent-setup"]}' >"$agent/settings.json"
bash "$root/merge-theme.sh" "$repo_dev/pi/themes/kokomi-theme.json" "$agent"
[ -f "$agent/themes/kokomi-theme.json" ] || fail "the theme file was not installed"
out="$(jq -r '.theme' "$agent/settings.json")"
[ "$out" = kokomi-theme ] || fail "the theme was not selected (got $out)"
out="$(jq -r '.packages[0]' "$agent/settings.json")"
[ "$out" = /opt/pi-packages/my-agent-setup ] || fail "the merge clobbered other settings"
[ ! -e "$agent/settings.json.tmp" ] || fail "a staged temp file was left behind"
echo "ok 1 - theme merge keeps every other setting"

# --- 2. trust merge adds the repo and keeps existing entries ------------------
printf '%s\n' '{"/other/repo":true}' >"$agent/trust.json"
bash "$root/merge-trust.sh" "$tmp/repo" "$agent"
jq -e --arg r "$tmp/repo" '.[$r] == true and .["/other/repo"] == true' \
	"$agent/trust.json" >/dev/null || fail "the trust merge lost an entry"
[ ! -e "$agent/trust.tmp" ] && [ ! -e "$agent/trust.json.tmp" ] || {
	fail "a staged trust temp file was left behind"
}
echo "ok 2 - trust merge adds the repo without dropping existing trusts"

# --- 3. trust merge on a fresh volume creates the file ------------------------
rm "$agent/trust.json"
bash "$root/merge-trust.sh" "$tmp/repo" "$agent"
jq -e --arg r "$tmp/repo" '. == {($r): true}' "$agent/trust.json" >/dev/null || {
	fail "a fresh trust.json was not created correctly"
}
echo "ok 3 - trust merge creates the file on a fresh volume"

# --- 4. zsh seeding is idempotent and appends exactly once --------------------
touch "$tmp/home/.zshrc"
bash "$root/seed-zsh-p10k.sh" "$tmp/repo/.devcontainer" "$tmp/home"
bash "$root/seed-zsh-p10k.sh" "$tmp/repo/.devcontainer" "$tmp/home"
[ "$(grep -cxF 'source /home/vscode/.aliases.zsh' "$tmp/home/.zshrc")" = 1 ] || {
	fail "the aliases line was not appended exactly once"
}
[ "$(grep -cxF 'source /home/vscode/powerlevel10k/powerlevel10k.zsh-theme' "$tmp/home/.zshrc")" = 1 ] || {
	fail "the p10k line was not appended exactly once"
}
[ "$(grep -cxF '[[ -f ~/.p10k.zsh ]] && source ~/.p10k.zsh' "$tmp/home/.zshrc")" = 1 ] || {
	fail "the p10k config line was not appended exactly once"
}
[ "$(cat "$tmp/home/.p10k.zsh")" = '# p10k config' ] || fail "p10k.zsh was not installed"
[ "$(cat "$tmp/home/.tmux.conf")" = '# tmux config' ] || fail "tmux.conf was not installed"
echo "ok 4 - zsh/Powerlevel10k seeding is idempotent"

# --- 5. an invalid settings.json is reported and rewritten, not clobbered ----
printf '%s\n' '{truncated' >"$agent/settings.json"
out="$(bash "$root/merge-theme.sh" "$repo_dev/pi/themes/kokomi-theme.json" "$agent" 2>&1)"
printf '%s\n' "$out" | grep -q 'was not valid JSON; rewriting it' || {
	fail "an invalid settings.json was rewritten without a message naming it"
}
jq -e '.theme == "kokomi-theme"' "$agent/settings.json" >/dev/null || {
	fail "the rewritten settings.json is not valid theme JSON"
}
echo "ok 5 - an invalid settings.json is announced and rewritten, not silently clobbered"

printf 'canonical-blocks: all tests passed\n'
