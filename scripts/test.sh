#!/usr/bin/env bash
# Self-test: validate the skills, then exercise install.sh and log.sh in a
# throwaway HOME. Never touches the real home directory.
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
INSTALL="$REPO/scripts/install.sh"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/agent-skills-test.XXXXXX")"

# The live stale-link case needs a root under one of the installer's stale
# prefixes (/opt/pi-packages/my-agent-setup-*), so it cannot live under $WORK:
# the installer recognises a stale link by its absolute target string. The name
# is unique to this invocation, and a root is removed only when this run
# created it - a directory that already exists at the name is never touched.
STALE_PACKAGES="/opt/pi-packages"
stale_root=""
stale_root_owned=""
stale_parent_orig=""

# The nested stale layout roots the checkout one level deeper inside its own
# root (/opt/agent-setup-vibe/my-agent-setup/...), which has no unique-name
# freedom: the leaf directory must be called exactly my-agent-setup for the
# recorded stale target to name it. The leaf is therefore claimed atomically
# with plain mkdir - a run that loses it (a real old layout, a competitor)
# simply skips the live case instead of touching the directory.
nested_root=""
nested_root_owned=""
nested_parent_orig=""

# provision_stale_root <root> - create <root> for the live stale-link case and
# mark it owned only when this invocation created it. Only the shared parent
# is provisioned (created with mkdir -p if absent, made writable with a sudo
# chown if needed, so the plain leaf mkdir below can run); the parent itself
# is never claimed or removed. The unique leaf is then created with plain
# mkdir, which fails when a competitor - a real package, a leftover, a
# concurrent run - created it first. Ownership is marked only when that exact
# mkdir succeeds, so claiming the leaf is the same atomic act as creating it:
# there is no check-then-create window in which this run could end up owning
# (and later removing) another process's directory, and nothing is ever
# written to or removed from one.
provision_stale_root() {
	local stale_parent
	stale_root_owned=""
	stale_parent_orig=""
	stale_root="$1"
	stale_parent="$(dirname "$stale_root")"
	if [ ! -e "$stale_parent" ] && ! mkdir -p "$stale_parent" 2>/dev/null; then
		sudo -n mkdir -p "$stale_parent" 2>/dev/null || return 1
	fi
	if [ ! -w "$stale_parent" ]; then
		stale_parent_orig="$(stat -c '%U:%G' "$stale_parent" 2>/dev/null || true)"
		sudo -n chown "$(id -u):$(id -g)" "$stale_parent" 2>/dev/null || return 1
	fi
	mkdir "$stale_root" 2>/dev/null || return 1
	stale_root_owned=1
}

# release_stale_root - remove the stale root, but only what this run created,
# and restore the parent's ownership if provisioning had to change it.
release_stale_root() {
	if [ -n "$stale_root_owned" ] && [ -d "$stale_root" ]; then
		rm -rf "$stale_root" 2>/dev/null ||
			sudo -n rm -rf "$stale_root" 2>/dev/null || true
	fi
	if [ -n "$stale_parent_orig" ] && [ -d "$(dirname "$stale_root")" ]; then
		sudo -n chown "$stale_parent_orig" "$(dirname "$stale_root")" 2>/dev/null || true
	fi
	stale_root_owned=""
	stale_parent_orig=""
}

# provision_nested_root - create /opt/agent-setup-vibe/my-agent-setup for the
# live nested stale-link case and mark it owned only when this invocation
# created it. The same protocol as provision_stale_root, one level down: only
# the parent /opt/agent-setup-vibe is provisioned (created with sudo mkdir -p
# if absent, made writable with a sudo chown if needed; /opt itself is never
# touched) and never claimed or removed; the fixed-name leaf is then created
# with plain mkdir, so a directory already there - a real old layout or
# another run's claim - is never claimed or removed. A directory at the
# fixed leaf name is detected before the parent is made writable, so the
# vibe root is never chowned for a claim that cannot happen; the check only
# gates provisioning, and the claim itself stays the atomic plain mkdir
# below, which fails on anything that appears in the window between.
provision_nested_root() {
	nested_root_owned=""
	nested_parent_orig=""
	nested_root="/opt/agent-setup-vibe/my-agent-setup"
	if [ -e "$nested_root" ]; then
		return 1
	fi
	if [ ! -d /opt/agent-setup-vibe ] && ! mkdir -p /opt/agent-setup-vibe 2>/dev/null; then
		sudo -n mkdir -p /opt/agent-setup-vibe 2>/dev/null || return 1
	fi
	if [ ! -w /opt/agent-setup-vibe ]; then
		nested_parent_orig="$(stat -c '%U:%G' /opt/agent-setup-vibe 2>/dev/null || true)"
		sudo -n chown "$(id -u):$(id -g)" /opt/agent-setup-vibe 2>/dev/null || return 1
	fi
	mkdir "$nested_root" 2>/dev/null || return 1
	nested_root_owned=1
}

# release_nested_root - remove the nested leaf only when this run created it,
# and restore the parent's ownership if provisioning had to change it.
release_nested_root() {
	if [ -n "$nested_root_owned" ] && [ -d "$nested_root" ]; then
		rm -rf "$nested_root" 2>/dev/null ||
			sudo -n rm -rf "$nested_root" 2>/dev/null || true
	fi
	if [ -n "$nested_parent_orig" ] && [ -d /opt/agent-setup-vibe ]; then
		sudo -n chown "$nested_parent_orig" /opt/agent-setup-vibe 2>/dev/null || true
	fi
	nested_root_owned=""
	nested_parent_orig=""
}

trap 'rm -rf "$WORK"; release_stale_root; release_nested_root' EXIT

export HOME="$WORK/home"
export XDG_STATE_HOME="$WORK/state"
mkdir -p "$HOME"

passed=0
fail() {
	printf 'FAIL: %s\n' "$*" >&2
	exit 1
}
ok() {
	passed=$((passed + 1))
	printf 'ok %d - %s\n' "$passed" "$*"
}
quiet() { "$@" >/dev/null 2>&1; }

skill_count="$(find "$REPO/skills" -mindepth 2 -maxdepth 2 -name SKILL.md | wc -l | tr -d ' ')"
dest="$HOME/.agents/skills"

# --- validator --------------------------------------------------------------
python3 "$REPO/scripts/validate.py" >/dev/null || fail "validate.py reports problems"
ok "validate.py passes on the repository"

copy="$WORK/repo-copy"
mkdir -p "$copy"
(cd "$REPO" && tar --exclude=.git --exclude=.worktrees -cf - .) | (cd "$copy" && tar -xf -)
printf -- '---\nname: tdd\ndescription: "x"\nargument-hint: "y"\n---\nbody\n' >"$copy/skills/tdd/SKILL.md"
errors="$(python3 "$copy/scripts/validate.py" 2>&1)" && fail "validate.py accepted a broken skill"
printf '%s' "$errors" | grep -q "'argument-hint' is not portable" || fail "validate.py missed the non-portable key"
printf '%s' "$errors" | grep -q "needs 'Use when:' triggers" || fail "validate.py missed the missing triggers"
ok "validate.py rejects non-portable frontmatter and missing triggers"

(cd "$REPO" && tar --exclude=.git --exclude=.worktrees -cf - .) | (cd "$copy" && tar -xf -)
# shellcheck disable=SC2016 # the backticks are literal Markdown
printf '\nLoad the `implement` skill.\n' >>"$copy/skills/tdd/SKILL.md"
errors="$(python3 "$copy/scripts/validate.py" 2>&1)" && fail "validate.py accepted loading a user-invoked skill"
printf '%s' "$errors" | grep -q "loads user-invoked skill 'implement'" || fail "validate.py missed the user-invoked load"
ok "validate.py rejects a model-invoked skill loading a user-invoked one"

(cd "$REPO" && tar --exclude=.git --exclude=.worktrees -cf - .) | (cd "$copy" && tar -xf -)
# shellcheck disable=SC2016 # the backticks are literal Markdown
printf '\nThen run `handoff`.\n' >>"$copy/skills/tdd/SKILL.md"
errors="$(python3 "$copy/scripts/validate.py" 2>&1)" && fail "validate.py accepted a bare user-invoked name"
printf '%s' "$errors" | grep -q "refers to user-invoked skill as \`handoff\`" || fail "validate.py missed the bare name"
ok "validate.py rejects other wording that points a model-invoked skill at a user-invoked one"

(cd "$REPO" && tar --exclude=.git --exclude=.worktrees -cf - .) | (cd "$copy" && tar -xf -)
# The repo-wide link walk gates tracked documentation and must not descend
# into .worktrees/: those are gitignored, throwaway per-session checkouts —
# a stale host worktree's links moved with its branch, a live worker's
# node_modules ships upstream READMEs — and on a devcontainer host the
# mounted checkout carries them all, which went red inside the container.
mkdir -p "$copy/.worktrees/stale-worker"
printf '# Stale worker checkout\n\nSee [the moved doc](no-such-file.md).\n' >"$copy/.worktrees/stale-worker/NOTES.md"
quiet python3 "$copy/scripts/validate.py" || fail "validate.py tripped on a stale .worktrees checkout"
printf '\n[also gone](docs/no-such-doc.md)\n' >>"$copy/AGENTS.md"
errors="$(python3 "$copy/scripts/validate.py" 2>&1)" && fail "validate.py accepted a broken link in a tracked doc"
printf '%s' "$errors" | grep -q "broken link 'docs/no-such-doc.md'" || fail "validate.py missed a broken link in a tracked doc"
ok "validate.py gates tracked docs and skips .worktrees/"

# --- default install ---------------------------------------------------------
quiet "$INSTALL" || fail "default install failed"
[ "$(find "$dest" -mindepth 1 -maxdepth 1 -type l | wc -l | tr -d ' ')" = "$skill_count" ] ||
	fail "expected $skill_count symlinks in $dest"
for link in "$dest"/*; do
	[ -f "$link/SKILL.md" ] || fail "$link does not resolve to a skill"
done
ok "default install links every skill into ~/.agents/skills"

out="$("$INSTALL")"
printf '%s\n' "$out" | grep -q 'linked' && fail "re-running install relinked skills"
ok "re-running install is a no-op"

# --- collisions --------------------------------------------------------------
rm "$dest/tdd"
mkdir "$dest/tdd"
printf 'mine\n' >"$dest/tdd/SKILL.md"
quiet "$INSTALL" && fail "install overwrote a foreign directory without --force"
[ "$(cat "$dest/tdd/SKILL.md")" = "mine" ] || fail "foreign directory was modified"
ok "install refuses to replace a foreign entry and exits non-zero"

quiet "$INSTALL" --force || fail "install --force failed"
[ -L "$dest/tdd" ] || fail "--force did not link tdd"
backup="$(find "$XDG_STATE_HOME/agent-skills/backups" -path '*/tdd/SKILL.md' | head -n 1)"
[ -n "$backup" ] && [ "$(cat "$backup")" = "mine" ] || fail "--force did not back up the foreign entry"
ok "install --force backs up the foreign entry before replacing it"

# --- selection, dry run, guards -------------------------------------------------
quiet "$INSTALL" --target "$WORK/picked" --skills tdd,handoff || fail "--skills install failed"
[ "$(find "$WORK/picked" -mindepth 1 -maxdepth 1 | wc -l | tr -d ' ')" = "2" ] || fail "--skills installed the wrong set"
ok "--skills installs only the named skills"

quiet "$INSTALL" --skills nope && fail "--skills accepted an unknown skill"
ok "--skills rejects unknown skill names"

quiet "$INSTALL" --target "$WORK/dry" --dry-run --instructions "$WORK/dry.md" || fail "--dry-run failed"
[ ! -e "$WORK/dry" ] && [ ! -e "$WORK/dry.md" ] || fail "--dry-run changed the filesystem"
ok "--dry-run changes nothing"

quiet "$INSTALL" --target "$REPO/skills" && fail "install into the repository was allowed"
ln -s "$REPO" "$WORK/repo-link"
quiet "$INSTALL" --target "$WORK/repo-link/nested" && fail "install through a symlink into the repository was allowed"
[ ! -e "$REPO/nested" ] || fail "install wrote into the repository"
ok "install refuses destinations that resolve inside the repository"

# --- copy mode ---------------------------------------------------------------
quiet "$INSTALL" --copy --target "$WORK/copies" || fail "--copy install failed"
[ -d "$WORK/copies/tdd" ] && [ ! -L "$WORK/copies/tdd" ] || fail "--copy did not copy"
[ -x "$WORK/copies/show-me-your-work/scripts/log.sh" ] || fail "--copy lost the executable bit"
printf 'stale\n' >"$WORK/copies/tdd/stale.txt"
quiet "$INSTALL" --copy --target "$WORK/copies" || fail "--copy refresh failed"
[ ! -e "$WORK/copies/tdd/stale.txt" ] || fail "--copy refresh kept stale files"
ok "--copy installs real directories and refreshes them on re-run"

mkdir "$WORK/copies/someone-elses"
quiet "$INSTALL" --uninstall --target "$WORK/copies" || fail "--uninstall of copies failed"
[ "$(ls "$WORK/copies")" = "someone-elses" ] || fail "--uninstall left copies or removed a foreign entry"
ok "--uninstall removes copies and leaves foreign entries"

# --- instructions block ------------------------------------------------------
agents_md="$WORK/codex/AGENTS.md"
quiet "$INSTALL" --target "$WORK/t1" --instructions "$agents_md" || fail "--instructions on a new file failed"
grep -qxF '<!-- agent-skills:begin -->' "$agents_md" || fail "block not written to a new file"
ok "--instructions creates the file and writes the block"

printf '# Mine\n\nKeep this.\n' >"$agents_md"
cp "$agents_md" "$WORK/original.md"
quiet "$INSTALL" --target "$WORK/t1" --instructions "$agents_md"
quiet "$INSTALL" --target "$WORK/t1" --instructions "$agents_md"
[ "$(grep -cxF '<!-- agent-skills:begin -->' "$agents_md")" = "1" ] || fail "block duplicated on re-run"
head -n 3 "$agents_md" | cmp -s - "$WORK/original.md" || fail "existing content was not preserved"
grep -qF 'prove-it-works' "$agents_md" || fail "snippet content missing"
grep -qF 'Explaining permission requests' "$agents_md" || fail "permission explanation snippet missing"
grep -qF "Skill files: \`$WORK/t1/<name>/SKILL.md\`" "$agents_md" || fail "skill location line missing"
ok "--instructions is idempotent and preserves existing content"

quiet "$INSTALL" --uninstall --target "$WORK/t1" --instructions "$agents_md" || fail "--uninstall --instructions failed"
cmp -s "$agents_md" "$WORK/original.md" || fail "uninstall did not restore the original file"
ok "--uninstall --instructions restores the original file"

printf 'shared\n' >"$WORK/real.md"
ln -s "$WORK/real.md" "$WORK/linked.md"
quiet "$INSTALL" --target "$WORK/t1" --instructions "$WORK/linked.md"
if [ ! -L "$WORK/linked.md" ] || ! grep -qF 'agent-skills:end' "$WORK/real.md"; then
	fail "symlinked instruction file was replaced"
fi
ok "--instructions writes through a symlinked instruction file"

printf '<!-- agent-skills:begin -->\n' >"$WORK/broken.md"
quiet "$INSTALL" --target "$WORK/t1" --instructions "$WORK/broken.md" && fail "unbalanced markers were accepted"
ok "--instructions refuses unbalanced markers"

printf 'a\n<!-- agent-skills:end -->\nmine\n<!-- agent-skills:begin -->\nmore mine\n' >"$WORK/reversed.md"
cp "$WORK/reversed.md" "$WORK/reversed.orig"
quiet "$INSTALL" --target "$WORK/t1" --instructions "$WORK/reversed.md" && fail "reversed markers were accepted"
quiet "$INSTALL" --uninstall --instructions "$WORK/reversed.md" && fail "reversed markers were accepted on uninstall"
cmp -s "$WORK/reversed.md" "$WORK/reversed.orig" || fail "a file with reversed markers was modified"
ok "--instructions refuses misordered markers and leaves the file untouched"

crlf="$WORK/crlf.md"
printf '# Mine\r\n' >"$crlf"
quiet "$INSTALL" --target "$WORK/t1" --instructions "$crlf"
quiet "$INSTALL" --target "$WORK/t1" --instructions "$crlf"
[ "$(grep -c 'agent-skills:begin' "$crlf")" = "1" ] || fail "CRLF file got a duplicated block"
[ "$(grep -c $'\r$' "$crlf")" = "$(wc -l <"$crlf" | tr -d ' ')" ] || fail "CRLF file got mixed line endings"
quiet "$INSTALL" --uninstall --instructions "$crlf"
[ "$(cat "$crlf")" = $'# Mine\r' ] || fail "uninstall did not restore the CRLF file"
ok "--instructions handles CRLF files without duplicating the block"

quiet "$INSTALL" || fail "reinstall before instructions-only uninstall failed"
printf 'x\n' >"$WORK/only.md"
quiet "$INSTALL" --target "$WORK/t1" --instructions "$WORK/only.md"
quiet "$INSTALL" --uninstall --instructions "$WORK/only.md" || fail "instructions-only uninstall failed"
[ "$(find "$dest" -mindepth 1 -maxdepth 1 -type l | wc -l | tr -d ' ')" = "$skill_count" ] ||
	fail "instructions-only uninstall removed skills"
ok "--uninstall with only --instructions leaves installed skills alone"

# --- --instructions-only -----------------------------------------------------
pi_home="$WORK/pi-home"
mkdir -p "$pi_home"
quiet env HOME="$pi_home" "$INSTALL" --instructions-only "$WORK/pi-agents.md" --dry-run ||
	fail "--instructions-only --dry-run failed"
[ ! -e "$WORK/pi-agents.md" ] && [ ! -e "$pi_home/.agents" ] ||
	fail "--instructions-only --dry-run modified the filesystem"

printf '# Pi\n' >"$WORK/pi-agents.md"
quiet env HOME="$pi_home" "$INSTALL" --instructions-only "$WORK/pi-agents.md" ||
	fail "--instructions-only install failed"
grep -qxF '<!-- agent-skills:begin -->' "$WORK/pi-agents.md" ||
	fail "--instructions-only did not write managed block"
! grep -qF 'Skill files:' "$WORK/pi-agents.md" ||
	fail "--instructions-only should not write Skill files: line"
[ ! -e "$pi_home/.agents/skills" ] ||
	fail "--instructions-only created ~/.agents/skills"

quiet env HOME="$pi_home" "$INSTALL" --uninstall --instructions-only "$WORK/pi-agents.md" ||
	fail "--uninstall --instructions-only failed"
[ "$(cat "$WORK/pi-agents.md")" = "# Pi" ] ||
	fail "--uninstall --instructions-only did not remove managed block cleanly"
[ ! -e "$pi_home/.agents/skills" ] ||
	fail "--uninstall --instructions-only created ~/.agents/skills"
ok "--instructions-only writes and uninstalls the block without creating ~/.agents/skills"

ln -s "$REPO/skills/renamed-away" "$dest/renamed-away"
quiet "$INSTALL" || fail "install with a stale link failed"
[ ! -L "$dest/renamed-away" ] || fail "stale link to a removed skill was kept"
ok "install prunes links to skills that no longer exist"

ln -s "$WORK/nowhere" "$WORK/dangling-dest"
quiet "$INSTALL" --target "$WORK/dangling-dest" && fail "a dangling destination symlink was accepted"
[ ! -e "$WORK/nowhere" ] || fail "install followed a dangling destination"
ok "install refuses a dangling destination symlink"

# --- uninstall ---------------------------------------------------------------
mkdir "$dest/other-skill"
quiet "$INSTALL" --uninstall || fail "--uninstall failed"
[ "$(ls "$dest")" = "other-skill" ] || fail "--uninstall left links or removed a foreign entry"
ok "--uninstall removes only this repository's links"

# --- --vibe --------------------------------------------------------------------
# Each case uses its own HOME. A stub 'vibe' on PATH stands in for the CLI so the
# real one is never installed, and stub 'uv' executables record their invocation.
# The plugin assertions read files through the installed entry, so they hold for
# symlinks, junctions, and copies alike.
vibe_home="$WORK/vibe-home"
mkdir -p "$vibe_home"
vibe_bin="$WORK/vibe-bin"
mkdir -p "$vibe_bin"
printf '#!/bin/sh\nexit 0\n' >"$vibe_bin/vibe"
chmod +x "$vibe_bin/vibe"
vdest="$vibe_home/.agents/skills"
vagents="$vibe_home/.vibe/AGENTS.md"
vplug="$vibe_home/.vibe/plugins/my-agent-vibe"

quiet env HOME="$vibe_home" PATH="$vibe_bin:$PATH" "$INSTALL" --vibe || fail "--vibe install failed"
[ "$(find "$vdest" -mindepth 1 -maxdepth 1 | wc -l | tr -d ' ')" = "$skill_count" ] ||
	fail "--vibe did not install every skill into ~/.agents/skills"
[ -f "$vdest/tdd/SKILL.md" ] || fail "--vibe skills do not resolve"
[ -f "$vagents" ] || fail "--vibe did not write ~/.vibe/AGENTS.md"
[ "$(grep -cxF '<!-- agent-skills:begin -->' "$vagents")" = "1" ] || fail "--vibe wrote the block more than once"
grep -qF 'Skill files: `~/.agents/skills/<name>/SKILL.md`' "$vagents" ||
	fail "--vibe block lacks the skill location line"
[ -f "$vplug/plugin.json" ] || fail "--vibe did not install the plugin"
cmp -s "$vplug/plugin.json" "$REPO/vibe-plugin/plugin.json" ||
	fail "the installed plugin is not this repo's vibe-plugin"
[ ! -e "$vibe_home/.vibe/config.toml" ] || fail "--vibe must not touch ~/.vibe/config.toml"
ok "--vibe installs skills, snippet, and plugin without touching config.toml"

case "$(uname -s)" in
MINGW* | MSYS* | CYGWIN*)
	# On Windows 'ln -s' deep-copies skills without the copy marker, so a
	# default-mode re-run hits the pre-existing "skipped" path for them and
	# exits non-zero; the plugin, which --vibe tracks exactly, is what is
	# asserted here.
	out="$(env HOME="$vibe_home" PATH="$vibe_bin:$PATH" "$INSTALL" --vibe 2>&1)" || true
	;;
*)
	out="$(env HOME="$vibe_home" PATH="$vibe_bin:$PATH" "$INSTALL" --vibe)"
	;;
esac
printf '%s\n' "$out" | grep -q 'linked plugin' && fail "re-running --vibe relinked the plugin"
printf '%s\n' "$out" | grep -q 'unchanged plugin' || fail "re-run did not recognize the installed plugin"
[ "$(ls "$vibe_home/.vibe/plugins")" = "my-agent-vibe" ] || fail "re-run changed the plugin directory"
ok "re-running --vibe keeps the plugin in place"

# The CLI step: 'vibe' absent and a stub uv on a minimal PATH that records the
# command instead of installing anything. A fresh HOME, so the run also installs
# everything else and stays host-independent. The minimal PATH keeps the
# Windows system directory, where cmd.exe (junction creation) lives.
sys32=""
command -v cygpath >/dev/null 2>&1 && sys32=":$(cygpath -u "${SYSTEMROOT:-}")/System32"
uv_log="$WORK/uv.log"
uv_bin="$WORK/uv-bin"
mkdir -p "$uv_bin"
printf '#!/bin/sh\necho "$@" >>"%s"\n' "$uv_log" >"$uv_bin/uv"
chmod +x "$uv_bin/uv"
vibe_home_uv="$WORK/vibe-home-uv"
mkdir -p "$vibe_home_uv"
quiet env HOME="$vibe_home_uv" PATH="$uv_bin:/usr/bin:/bin$sys32" "$INSTALL" --vibe ||
	fail "--vibe failed while installing the CLI"
grep -qx 'tool install --python 3.14 mistral-vibe' "$uv_log" ||
	fail "uv was not invoked with 'tool install --python 3.14 mistral-vibe'"
ok "--vibe installs the CLI with 'uv tool install --python 3.14 mistral-vibe'"

# When the pinned Python is unavailable, the install retries without the pin.
uv_log2="$WORK/uv-fallback.log"
uv_bin2="$WORK/uv-bin-fallback"
mkdir -p "$uv_bin2"
cat >"$uv_bin2/uv" <<EOF
#!/bin/sh
case " \$* " in
*" --python 3.14 "*) echo "stub: no Python 3.14" >&2; exit 1 ;;
esac
echo "\$@" >>"$uv_log2"
exit 0
EOF
chmod +x "$uv_bin2/uv"
vibe_home_uv2="$WORK/vibe-home-uv-fallback"
mkdir -p "$vibe_home_uv2"
quiet env HOME="$vibe_home_uv2" PATH="$uv_bin2:/usr/bin:/bin$sys32" "$INSTALL" --vibe ||
	fail "--vibe failed when the pinned Python is unavailable"
grep -qx 'tool install mistral-vibe' "$uv_log2" ||
	fail "uv was not retried without the Python pin"
grep -q -- '--python' "$uv_log2" && fail "the retry kept the Python pin"
ok "--vibe retries without the Python pin when 3.14 is unavailable"

# No CLI and no uv anywhere: --dry-run announces the CLI install and touches nothing.
vibe_home2="$WORK/vibe-home-dry"
mkdir -p "$vibe_home2"
out="$(env HOME="$vibe_home2" PATH="/usr/bin:/bin" "$INSTALL" --vibe --dry-run 2>&1)" ||
	fail "--vibe --dry-run failed without a CLI"
case "$(uname -s)" in
MINGW* | MSYS* | CYGWIN*)
	printf '%s\n' "$out" | grep -q 'https://astral.sh/uv/install.ps1' ||
		fail "the Windows uv instructions were not printed"
	;;
*)
	printf '%s\n' "$out" | grep -q 'https://astral.sh/uv/install.sh' ||
		fail "the uv installer was not announced"
	printf '%s\n' "$out" | grep -q 'uv tool install --python 3.14 mistral-vibe' ||
		fail "the CLI install command was not announced"
	;;
esac
[ ! -e "$vibe_home2/.vibe" ] && [ ! -e "$vibe_home2/.agents" ] ||
	fail "--vibe --dry-run changed the filesystem"
ok "--vibe --dry-run without a CLI announces the install and changes nothing"

# A foreign plugin directory is refused without --force and backed up with it.
rm -rf "$vplug"
mkdir "$vplug"
printf 'foreign\n' >"$vplug/plugin.json"
printf 'mine\n' >"$vplug/marker.txt"
quiet env HOME="$vibe_home" PATH="$vibe_bin:$PATH" "$INSTALL" --vibe &&
	fail "--vibe replaced a foreign plugin without --force"
[ "$(cat "$vplug/marker.txt")" = "mine" ] || fail "the foreign plugin was modified"
quiet env HOME="$vibe_home" PATH="$vibe_bin:$PATH" "$INSTALL" --vibe --force ||
	fail "--vibe --force failed to replace the foreign plugin"
cmp -s "$vplug/plugin.json" "$REPO/vibe-plugin/plugin.json" ||
	fail "--force did not install this repo's plugin"
vplug_backup="$(find "$XDG_STATE_HOME/agent-skills/backups" -path '*/my-agent-vibe/marker.txt' | head -n 1)"
[ -n "$vplug_backup" ] && [ "$(cat "$vplug_backup")" = "mine" ] ||
	fail "--force did not back up the foreign plugin"
ok "--vibe refuses a foreign plugin and --force backs it up first"

# --- stale managed links from prior layouts -------------------------------------
# Earlier release layouts installed the skills and the plugin through absolute
# roots outside any checkout (/agent-setup-vibe, /opt/agent-setup-vibe,
# /opt/pi-packages/my-agent-setup-*). A link into one of those roots is this
# installer's own work from an older layout even though it does not point into
# the current checkout, so a re-run must migrate it without --force, while a
# foreign link at the same names stays refused. The cases depend on real
# symlinks, so Windows (where `ln -s` deep-copies) skips the section, like the
# symlink-dependent cases above.
case "$(uname -s)" in
MINGW* | MSYS* | CYGWIN*) ;;
*)
	# Regression guard for the harness itself: a root that already exists at a
	# stale-root name is not this run's work, so provisioning must decline it
	# and cleanup must leave it - and its canary - untouched.
	guard_root="$STALE_PACKAGES/my-agent-setup-guard-$$-$RANDOM"
	if mkdir -p "$guard_root" 2>/dev/null ||
		{ sudo -n mkdir -p "$guard_root" 2>/dev/null &&
			sudo -n chown "$(id -u):$(id -g)" "$guard_root" 2>/dev/null; }; then
		printf 'canary\n' >"$guard_root/canary"
		if provision_stale_root "$guard_root"; then
			release_stale_root
			fail "provisioning claimed a pre-existing stale root"
		fi
		[ -f "$guard_root/canary" ] || fail "cleanup removed a pre-existing canary"
		release_stale_root
		rm -rf "$guard_root" 2>/dev/null || sudo -n rm -rf "$guard_root" 2>/dev/null || true
		ok "a pre-existing stale root is never claimed or removed"

	# Regression guard for the TOCTOU ownership race: a competitor that creates
	# the leaf in the window before the real mkdir must not let this run claim
	# (and later remove) it. The stub mkdir below deterministically plays the
	# competitor: for the race leaf and only for it, it creates the leaf and
	# its canary first and only then runs the real mkdir, which fails with
	# EEXIST - exactly what the real mkdir sees when it loses that race. With
	# the old check-then-mkdir -p code, mkdir -p succeeded on the competitor's
	# directory and the run claimed it; cleanup then deleted a foreign canary.
	race_root="$STALE_PACKAGES/my-agent-setup-race-$$-$RANDOM"
	race_bin="$WORK/race-bin"
	mkdir -p "$race_bin"
	race_mkdir="$(command -v mkdir)"
	cat >"$race_bin/mkdir" <<EOF
#!/bin/sh
if [ "\$1" = "$race_root" ]; then
	"$race_mkdir" "\$1"
	printf 'competitor\n' >"\$1/canary"
fi
exec "$race_mkdir" "\$@"
EOF
	chmod +x "$race_bin/mkdir"
	# Provisioning with the competitor on PATH interleaves the competitor's
	# win with every mkdir of the race leaf, whatever the host's privileges.
	# No canary afterwards means the parent itself could not be provisioned
	# and the case is skipped, like the live one below.
	if PATH="$race_bin:$PATH" provision_stale_root "$race_root"; then
		release_stale_root
		fail "provisioning claimed a leaf it lost the creation race for"
	fi
	if [ -f "$race_root/canary" ]; then
		release_stale_root
		[ "$(cat "$race_root/canary")" = "competitor" ] ||
			fail "cleanup removed a competitor's leaf or canary"
		rm -rf "$race_root" 2>/dev/null || sudo -n rm -rf "$race_root" 2>/dev/null || true
		ok "a leaf lost to a competitor is never claimed or removed"
	else
		printf 'note: could not provision %s (no write access and no passwordless sudo); race guard skipped\n' "$race_root" >&2
	fi
	else
		printf 'note: could not create %s (no write access and no passwordless sudo); pre-existing-root guard skipped\n' "$guard_root" >&2
	fi

	# Regression guard for the nested provisioning order: a directory already
	# at the fixed leaf name /opt/agent-setup-vibe/my-agent-setup is not this
	# run's work, so provisioning must decline it - and it must do so before
	# making the parent writable, so the vibe root is never chowned for a
	# claim that cannot happen. The parent is arranged root-owned and not
	# writable by this user (as in the real layout) when privileges allow, so
	# the chown the old chown-before-leaf-check order performed is actually
	# observable, and the leaf's canary pins that nothing is written into it
	# or removed from it. Needs sudo; skipped without it or when the leaf
	# name is already taken.
	nest_guard_leaf="/opt/agent-setup-vibe/my-agent-setup"
	nest_guard_owner=""
	nest_guard_leaf_made=""
	if [ ! -e "$nest_guard_leaf" ] &&
		{ [ -d /opt/agent-setup-vibe ] || sudo -n mkdir /opt/agent-setup-vibe 2>/dev/null; }; then
		nest_guard_owner="$(stat -c '%U:%G' /opt/agent-setup-vibe 2>/dev/null || true)"
		if sudo -n chown root:root /opt/agent-setup-vibe 2>/dev/null &&
			sudo -n mkdir "$nest_guard_leaf" 2>/dev/null; then
			nest_guard_leaf_made=1
			sudo -n sh -c "printf 'pre-existing\\n' >'$nest_guard_leaf/canary'" 2>/dev/null || true
			guard_note=""
			if provision_nested_root; then
				guard_note="provisioning claimed a pre-existing fixed nested leaf"
			elif [ "$(cat "$nest_guard_leaf/canary" 2>/dev/null)" != "pre-existing" ]; then
				guard_note="provisioning touched a pre-existing nested leaf's canary"
			elif [ "$(stat -c '%U:%G' /opt/agent-setup-vibe)" != "root:root" ]; then
				# The root-owned arrangement must survive the declined call: a
				# chown for a claim that cannot happen is itself the regression.
				guard_note="provisioning chowned the vibe root for a claim it could not make"
			fi
			if [ -n "$guard_note" ]; then
				sudo -n chown "$nest_guard_owner" /opt/agent-setup-vibe 2>/dev/null || true
				if [ -n "$nest_guard_leaf_made" ]; then
					sudo -n rm -rf "$nest_guard_leaf" 2>/dev/null || true
				fi
				fail "$guard_note"
			fi
			ok "a pre-existing fixed nested leaf is declined before any parent chown"
		fi
		sudo -n chown "$nest_guard_owner" /opt/agent-setup-vibe 2>/dev/null || true
		if [ -n "$nest_guard_leaf_made" ]; then
			sudo -n rm -rf "$nest_guard_leaf" 2>/dev/null || true
		fi
	else
		printf 'note: could not arrange %s (no write access and no passwordless sudo, or the leaf name is taken); nested pre-existing-leaf guard skipped\n' "$nest_guard_leaf" >&2
	fi

	# Dangling stale links: the old layout is gone and only the recorded
	# target names it. Migration must not need --force for these.
	dang_home="$WORK/stale-dangling-home"
	mkdir -p "$dang_home/.agents/skills" "$dang_home/.vibe/plugins"
	ln -s /agent-setup-vibe/skills/tdd "$dang_home/.agents/skills/tdd"
	ln -s /agent-setup-vibe/vibe-plugin "$dang_home/.vibe/plugins/my-agent-vibe"
	out="$(env HOME="$dang_home" PATH="$vibe_bin:$PATH" "$INSTALL" --vibe 2>&1)" ||
		fail "install refused a dangling stale managed link"
	printf '%s\n' "$out" | grep -q 'migrating stale tdd link' ||
		fail "the dangling stale skill link was not reported as migrated"
	printf '%s\n' "$out" | grep -q 'migrating stale plugin link' ||
		fail "the dangling stale plugin link was not reported as migrated"
	[ "$(readlink "$dang_home/.agents/skills/tdd")" = "$REPO/skills/tdd" ] ||
		fail "the dangling stale skill link was not relinked to this checkout"
	[ -f "$dang_home/.agents/skills/tdd/SKILL.md" ] ||
		fail "the migrated skill link does not resolve"
	[ "$(readlink "$dang_home/.vibe/plugins/my-agent-vibe")" = "$REPO/vibe-plugin" ] ||
		fail "the dangling stale plugin link was not relinked to this checkout"
	[ -f "$dang_home/.vibe/plugins/my-agent-vibe/plugin.json" ] ||
		fail "the migrated plugin link does not resolve"
	ok "install migrates dangling stale managed links without --force"

	# Live stale links: the old layout still exists on disk. The link is
	# replaced and the old layout's files are left untouched. Needs the
	# privileges to create the absolute stale root; skipped without them. The
	# root is unique to this run and removed only if this run created it.
	if provision_stale_root "$STALE_PACKAGES/my-agent-setup-test-$$-$RANDOM"; then
		live_home="$WORK/stale-live-home"
		mkdir -p "$live_home/.agents/skills" "$live_home/.vibe/plugins" \
			"$stale_root/skills/tdd" "$stale_root/vibe-plugin"
		printf 'stale-layout\n' >"$stale_root/skills/tdd/SKILL.md"
		printf '%s\n' '{"name": "stale-layout"}' >"$stale_root/vibe-plugin/plugin.json"
		ln -s "$stale_root/skills/tdd" "$live_home/.agents/skills/tdd"
		ln -s "$stale_root/vibe-plugin" "$live_home/.vibe/plugins/my-agent-vibe"
		quiet env HOME="$live_home" PATH="$vibe_bin:$PATH" "$INSTALL" --vibe ||
			fail "install refused a live stale managed link"
		[ "$(readlink "$live_home/.agents/skills/tdd")" = "$REPO/skills/tdd" ] ||
			fail "the live stale skill link was not relinked to this checkout"
		cmp -s "$live_home/.agents/skills/tdd/SKILL.md" "$REPO/skills/tdd/SKILL.md" ||
			fail "the migrated skill link does not read this checkout's skill"
		[ "$(readlink "$live_home/.vibe/plugins/my-agent-vibe")" = "$REPO/vibe-plugin" ] ||
			fail "the live stale plugin link was not relinked to this checkout"
		cmp -s "$live_home/.vibe/plugins/my-agent-vibe/plugin.json" "$REPO/vibe-plugin/plugin.json" ||
			fail "the migrated plugin link does not read this checkout's plugin"
		[ "$(cat "$stale_root/skills/tdd/SKILL.md")" = "stale-layout" ] ||
			fail "migration removed the old layout's files"
		ok "install migrates live stale managed links and leaves the old layout alone"
		release_stale_root
	else
		printf 'note: could not create %s (no write access and no passwordless sudo); live stale-link case skipped\n' "$stale_root" >&2
	fi

	# Nested stale links: one earlier layout nested the checkout inside the
	# vibe root (/opt/agent-setup-vibe/my-agent-setup/...), so the recorded
	# target carries one extra directory component before the managed subpath.
	# Dangling first: only the recorded target names the layout, so migration
	# must not need --force here either.
	nest_home="$WORK/stale-nested-home"
	mkdir -p "$nest_home/.agents/skills" "$nest_home/.vibe/plugins"
	ln -s /opt/agent-setup-vibe/my-agent-setup/skills/tdd "$nest_home/.agents/skills/tdd"
	ln -s /opt/agent-setup-vibe/my-agent-setup/vibe-plugin "$nest_home/.vibe/plugins/my-agent-vibe"
	out="$(env HOME="$nest_home" PATH="$vibe_bin:$PATH" "$INSTALL" --vibe 2>&1)" ||
		fail "install refused a dangling nested stale managed link"
	printf '%s\n' "$out" | grep -q 'migrating stale tdd link' ||
		fail "the dangling nested stale skill link was not reported as migrated"
	printf '%s\n' "$out" | grep -q 'migrating stale plugin link' ||
		fail "the dangling nested stale plugin link was not reported as migrated"
	[ "$(readlink "$nest_home/.agents/skills/tdd")" = "$REPO/skills/tdd" ] ||
		fail "the dangling nested stale skill link was not relinked to this checkout"
	[ -f "$nest_home/.agents/skills/tdd/SKILL.md" ] ||
		fail "the migrated nested skill link does not resolve"
	[ "$(readlink "$nest_home/.vibe/plugins/my-agent-vibe")" = "$REPO/vibe-plugin" ] ||
		fail "the dangling nested stale plugin link was not relinked to this checkout"
	[ -f "$nest_home/.vibe/plugins/my-agent-vibe/plugin.json" ] ||
		fail "the migrated nested plugin link does not resolve"
	ok "install migrates dangling nested stale managed links without --force"

	# Live nested stale links: the nested layout exists on disk. Like the live
	# flat case above, the link is replaced and the old layout's files are
	# left untouched; the fixed-name nested root means the case is skipped
	# whenever the name is already taken - by a real old layout or a rival
	# run - rather than claiming it.
	if provision_nested_root; then
		live_nest_home="$WORK/stale-nested-live-home"
		mkdir -p "$live_nest_home/.agents/skills" "$live_nest_home/.vibe/plugins" \
			"$nested_root/skills/tdd" "$nested_root/vibe-plugin"
		printf 'stale-layout\n' >"$nested_root/skills/tdd/SKILL.md"
		printf '%s\n' '{"name": "stale-layout"}' >"$nested_root/vibe-plugin/plugin.json"
		ln -s "$nested_root/skills/tdd" "$live_nest_home/.agents/skills/tdd"
		ln -s "$nested_root/vibe-plugin" "$live_nest_home/.vibe/plugins/my-agent-vibe"
		quiet env HOME="$live_nest_home" PATH="$vibe_bin:$PATH" "$INSTALL" --vibe ||
			fail "install refused a live nested stale managed link"
		[ "$(readlink "$live_nest_home/.agents/skills/tdd")" = "$REPO/skills/tdd" ] ||
			fail "the live nested stale skill link was not relinked to this checkout"
		cmp -s "$live_nest_home/.agents/skills/tdd/SKILL.md" "$REPO/skills/tdd/SKILL.md" ||
			fail "the migrated nested skill link does not read this checkout's skill"
		[ "$(readlink "$live_nest_home/.vibe/plugins/my-agent-vibe")" = "$REPO/vibe-plugin" ] ||
			fail "the live nested stale plugin link was not relinked to this checkout"
		cmp -s "$live_nest_home/.vibe/plugins/my-agent-vibe/plugin.json" "$REPO/vibe-plugin/plugin.json" ||
			fail "the migrated nested plugin link does not read this checkout's plugin"
		[ "$(cat "$nested_root/skills/tdd/SKILL.md")" = "stale-layout" ] ||
			fail "migration removed the nested old layout's files"
		ok "install migrates live nested stale managed links and leaves the old layout alone"
		release_nested_root
	else
		printf 'note: could not create %s (no write access and no passwordless sudo, or the name is taken); live nested stale-link case skipped\n' "/opt/agent-setup-vibe/my-agent-setup" >&2
	fi

	# Negative control: the nested alternative is exact. A look-alike package
	# name (my-agent-setup-evil) keeps the foreign-entry refusal - a naive
	# prefix or glob match would migrate it.
	ev_home="$WORK/stale-nested-evil-home"
	mkdir -p "$ev_home/.agents/skills" "$ev_home/.vibe/plugins" \
		"$WORK/evil-nested-tdd" "$WORK/evil-nested-plugin"
	printf 'mine\n' >"$WORK/evil-nested-tdd/SKILL.md"
	printf 'foreign\n' >"$WORK/evil-nested-plugin/plugin.json"
	ln -s /opt/agent-setup-vibe/my-agent-setup-evil/skills/tdd "$ev_home/.agents/skills/tdd"
	ln -s /opt/agent-setup-vibe/my-agent-setup-evil/vibe-plugin "$ev_home/.vibe/plugins/my-agent-vibe"
	if env HOME="$ev_home" PATH="$vibe_bin:$PATH" "$INSTALL" --vibe >"$WORK/stale-evil.out" 2>&1; then
		fail "a my-agent-setup-evil nested link was migrated without --force"
	fi
	[ "$(cat "$WORK/evil-nested-tdd/SKILL.md")" = "mine" ] ||
		fail "the my-agent-setup-evil skill link was modified"
	[ "$(cat "$WORK/evil-nested-plugin/plugin.json")" = "foreign" ] ||
		fail "the my-agent-setup-evil plugin link was modified"
	[ "$(readlink "$ev_home/.agents/skills/tdd")" = "/opt/agent-setup-vibe/my-agent-setup-evil/skills/tdd" ] ||
		fail "the my-agent-setup-evil skill link was changed by the refused install"
	[ "$(readlink "$ev_home/.vibe/plugins/my-agent-vibe")" = "/opt/agent-setup-vibe/my-agent-setup-evil/vibe-plugin" ] ||
		fail "the my-agent-setup-evil plugin link was changed by the refused install"
	grep -q 'use --force' "$WORK/stale-evil.out" ||
		fail "the my-agent-setup-evil refusal did not say how to proceed"
	ok "a my-agent-setup-evil nested stale-shape link stays refused without --force"

	# Negative control: deeper paths stay foreign too - only exactly one
	# directory level (my-agent-setup) between the root and the managed
	# subpath is the old layout's shape.
	deep_home="$WORK/stale-nested-deep-home"
	mkdir -p "$deep_home/.agents/skills" "$deep_home/.vibe/plugins" \
		"$WORK/deep-nested-tdd" "$WORK/deep-nested-plugin"
	printf 'mine\n' >"$WORK/deep-nested-tdd/SKILL.md"
	printf 'foreign\n' >"$WORK/deep-nested-plugin/plugin.json"
	ln -s /opt/agent-setup-vibe/my-agent-setup/nested/skills/tdd "$deep_home/.agents/skills/tdd"
	ln -s /opt/agent-setup-vibe/my-agent-setup/nested/vibe-plugin "$deep_home/.vibe/plugins/my-agent-vibe"
	if env HOME="$deep_home" PATH="$vibe_bin:$PATH" "$INSTALL" --vibe >"$WORK/stale-deep.out" 2>&1; then
		fail "a stale-shape link deeper than the nested managed shape was migrated"
	fi
	[ "$(cat "$WORK/deep-nested-tdd/SKILL.md")" = "mine" ] ||
		fail "the deeper nested skill link was modified"
	[ "$(cat "$WORK/deep-nested-plugin/plugin.json")" = "foreign" ] ||
		fail "the deeper nested plugin link was modified"
	[ "$(readlink "$deep_home/.agents/skills/tdd")" = "/opt/agent-setup-vibe/my-agent-setup/nested/skills/tdd" ] ||
		fail "the deeper nested skill link was changed by the refused install"
	[ "$(readlink "$deep_home/.vibe/plugins/my-agent-vibe")" = "/opt/agent-setup-vibe/my-agent-setup/nested/vibe-plugin" ] ||
		fail "the deeper nested plugin link was changed by the refused install"
	grep -q 'use --force' "$WORK/stale-deep.out" ||
		fail "the deeper-path refusal did not say how to proceed"
	ok "a stale-shape link one level deeper than the nested managed shape stays refused"

	# Negative controls: the nested alternative is the /opt vibe root's shape
	# - the layout that nested the checkout one level deeper existed only
	# there. The same my-agent-setup level under the other two stale roots
	# (/agent-setup-vibe, /opt/pi-packages/my-agent-setup-*) is not an old
	# layout's link and keeps the foreign-entry refusal - a root-agnostic
	# alternative would migrate it, so each refused install must also leave
	# both links pointing exactly where they did.
	mkdir -p "$WORK/nx-nested-tdd" "$WORK/nx-nested-plugin"
	printf 'mine\n' >"$WORK/nx-nested-tdd/SKILL.md"
	printf 'foreign\n' >"$WORK/nx-nested-plugin/plugin.json"
	for nx_root in /agent-setup-vibe /opt/pi-packages/my-agent-setup-notmine; do
		nx_home="$WORK/nx-home-$(printf '%s' "$nx_root" | tr '/' '_')"
		mkdir -p "$nx_home/.agents/skills" "$nx_home/.vibe/plugins"
		ln -s "$nx_root/my-agent-setup/skills/tdd" "$nx_home/.agents/skills/tdd"
		ln -s "$nx_root/my-agent-setup/vibe-plugin" "$nx_home/.vibe/plugins/my-agent-vibe"
		if env HOME="$nx_home" PATH="$vibe_bin:$PATH" "$INSTALL" --vibe >"$WORK/stale-nx.out" 2>&1; then
			fail "a nested stale-shape link under $nx_root was migrated without --force"
		fi
		[ "$(cat "$WORK/nx-nested-tdd/SKILL.md")" = "mine" ] ||
			fail "the $nx_root nested skill link's target was modified"
		[ "$(cat "$WORK/nx-nested-plugin/plugin.json")" = "foreign" ] ||
			fail "the $nx_root nested plugin link's target was modified"
		[ "$(readlink "$nx_home/.agents/skills/tdd")" = "$nx_root/my-agent-setup/skills/tdd" ] ||
			fail "the $nx_root nested skill link was changed by the refused install"
		[ "$(readlink "$nx_home/.vibe/plugins/my-agent-vibe")" = "$nx_root/my-agent-setup/vibe-plugin" ] ||
			fail "the $nx_root nested plugin link was changed by the refused install"
		grep -q 'use --force' "$WORK/stale-nx.out" ||
			fail "the $nx_root nested refusal did not say how to proceed"
		ok "a nested stale-shape link under $nx_root stays refused without --force"
	done

	# Control: a foreign link at the same names keeps the normal refusal.
	fr_home="$WORK/stale-foreign-home"
	mkdir -p "$fr_home/.agents/skills" "$fr_home/.vibe/plugins" \
		"$WORK/foreign-stale-tdd" "$WORK/foreign-stale-plugin"
	printf 'mine\n' >"$WORK/foreign-stale-tdd/SKILL.md"
	printf 'foreign\n' >"$WORK/foreign-stale-plugin/plugin.json"
	ln -s "$WORK/foreign-stale-tdd" "$fr_home/.agents/skills/tdd"
	ln -s "$WORK/foreign-stale-plugin" "$fr_home/.vibe/plugins/my-agent-vibe"
	if env HOME="$fr_home" PATH="$vibe_bin:$PATH" "$INSTALL" --vibe >"$WORK/stale-fr.out" 2>&1; then
		fail "install replaced a foreign link without --force"
	fi
	[ "$(cat "$WORK/foreign-stale-tdd/SKILL.md")" = "mine" ] ||
		fail "the foreign skill link was modified"
	[ "$(cat "$WORK/foreign-stale-plugin/plugin.json")" = "foreign" ] ||
		fail "the foreign plugin link was modified"
	[ "$(readlink "$fr_home/.agents/skills/tdd")" = "$WORK/foreign-stale-tdd" ] ||
		fail "the foreign skill link was changed by the refused install"
	[ "$(readlink "$fr_home/.vibe/plugins/my-agent-vibe")" = "$WORK/foreign-stale-plugin" ] ||
		fail "the foreign plugin link was changed by the refused install"
	grep -q 'use --force' "$WORK/stale-fr.out" ||
		fail "the foreign refusal did not say how to proceed"
	ok "a foreign link at the managed names is still refused without --force"
	;;
esac

# The uninstall roundtrip: exactly what --vibe installed, foreign entries left alone.
mkdir "$vdest/foreign-skill"
printf 'mine\n' >"$vdest/foreign-skill/SKILL.md"
mkdir "$vibe_home/.vibe/plugins/other-plugin"
printf 'keep\n' >"$vibe_home/.vibe/plugins/other-plugin/file"
[ "$(grep -cxF '<!-- agent-skills:begin -->' "$vagents")" = "1" ] ||
	fail "expected the snippet block to be present before uninstalling"
quiet env HOME="$vibe_home" "$INSTALL" --vibe --uninstall || fail "--vibe --uninstall failed"
[ ! -s "$vagents" ] || fail "--vibe --uninstall left content in ~/.vibe/AGENTS.md"
[ "$(cat "$vdest/foreign-skill/SKILL.md")" = "mine" ] || fail "the foreign skill was modified"
[ "$(ls "$vibe_home/.vibe/plugins")" = "other-plugin" ] ||
	fail "--vibe --uninstall left the plugin or removed a foreign one"
[ "$(cat "$vibe_home/.vibe/plugins/other-plugin/file")" = "keep" ] ||
	fail "the foreign plugin was modified"
case "$(uname -s)" in
MINGW* | MSYS* | CYGWIN*)
	# On Windows, 'ln -s' silently deep-copies, so the pre-existing skills
	# machinery cannot recognize its own default-mode entries for removal;
	# the plugin and snippet, which --vibe tracks, are asserted above.
	;;
*)
	[ "$(ls "$vdest")" = "foreign-skill" ] ||
		fail "--vibe --uninstall left skills or removed a foreign one"
	;;
esac
ok "--vibe --uninstall removes exactly what --vibe installed"

# --copy mode: a real plugin directory that refreshes on re-run and uninstalls.
vibe_home3="$WORK/vibe-home-copy"
mkdir -p "$vibe_home3"
vplug3="$vibe_home3/.vibe/plugins/my-agent-vibe"
quiet env HOME="$vibe_home3" PATH="$vibe_bin:$PATH" "$INSTALL" --vibe --copy ||
	fail "--vibe --copy failed"
[ -d "$vplug3" ] && [ ! -L "$vplug3" ] || fail "--copy did not install a real plugin directory"
[ "$(cat "$vplug3/.agent-skills-install")" = "$REPO" ] || fail "the plugin copy lacks the marker"
cmp -s "$vplug3/plugin.json" "$REPO/vibe-plugin/plugin.json" ||
	fail "the plugin copy is not this repo's plugin"
printf 'stale\n' >"$vplug3/stale.txt"
quiet env HOME="$vibe_home3" PATH="$vibe_bin:$PATH" "$INSTALL" --vibe --copy ||
	fail "--vibe --copy refresh failed"
[ ! -e "$vplug3/stale.txt" ] || fail "--copy refresh kept a stale plugin file"
quiet env HOME="$vibe_home3" "$INSTALL" --vibe --uninstall --copy || fail "--vibe --uninstall --copy failed"
[ ! -e "$vplug3" ] || fail "--uninstall --copy did not remove the plugin copy"
ok "--vibe --copy installs, refreshes, and uninstalls a plugin copy"

# --- show-me-your-work log helper ----------------------------------------------
log="$WORK/log/decisions.tsv"
"$REPO/skills/show-me-your-work/scripts/log.sh" "$log" build "=SUM(A1)" "tab	inside" "commit abc" "tests green"
[ "$(head -n 1 "$log")" = "$(cat "$REPO/skills/show-me-your-work/assets/decision-log-template.tsv")" ] ||
	fail "log header does not match the template"
row="$(sed -n 2p "$log")"
[ "$(printf '%s' "$row" | awk -F '\t' '{print NF}')" = "6" ] || fail "log row does not have 6 cells"
printf '%s' "$row" | cut -f 3 | grep -qxF "'=SUM(A1)" || fail "formula cell not neutralised"
ok "log.sh writes a header and a sanitised 6-cell row"

printf '\nall %d tests passed\n' "$passed"
