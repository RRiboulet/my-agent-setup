#!/usr/bin/env bash
# Install the skills in this repository into one or more agent-harness skill
# directories, and optionally add the routing snippet to instruction files.
# With --vibe, set up Mistral Vibe end to end: the CLI, the skills, the routing
# snippet in ~/.vibe/AGENTS.md, and the vibe-plugin/ plugin in ~/.vibe/plugins/.
# Run with --help for usage. Works with bash 3.2+ (macOS) and GNU or BSD tools.
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
SKILLS_SRC="$REPO/skills"
SNIPPET="$REPO/instructions/AGENTS.md"
PLUGIN_SRC="$REPO/vibe-plugin"
PLUGIN_NAME="my-agent-vibe"
VIBE_DIR="$HOME/.vibe"
VIBE_INSTRUCTIONS="$VIBE_DIR/AGENTS.md"
PLUGIN_DST_DIR="$VIBE_DIR/plugins"
PLUGIN_DST="$PLUGIN_DST_DIR/$PLUGIN_NAME"
COPY_MARKER=".agent-skills-install"
BEGIN_MARK="<!-- agent-skills:begin -->"
END_MARK="<!-- agent-skills:end -->"
# Marker comparison ignores surrounding whitespace and a CR, so CRLF files are recognised.
AWK_NORM='function norm(s) { sub(/\r$/, "", s); gsub(/^[ \t]+|[ \t]+$/, "", s); return s }
'


usage() {
	cat <<EOF
Install my-agent-setup skills and instructions.
For the pi coding agent, use: pi install <repo-or-path>

Usage: scripts/install.sh [destinations] [options]

Destinations (combine freely; default: --user):
  --user                  ~/.agents/skills  (Codex, pi, OpenCode, Cursor, Gemini CLI)
  --claude                ~/.claude/skills  (Claude Code)
  --project DIR           DIR/.agents/skills (one repository, shared with its team)
  --target DIR            any skills directory, or a harness not listed here
  --vibe                  Mistral Vibe: --user plus the routing snippet in
                          ~/.vibe/AGENTS.md and the vibe-plugin/ plugin linked
                          into ~/.vibe/plugins/my-agent-vibe (junction on
                          Windows, symlink elsewhere, --copy fallback); also
                          checks for the 'vibe' CLI and installs it with
                          'uv tool install --python 3.14 mistral-vibe' when
                          missing (installing uv itself on Linux/macOS)

Options:
  --skills a,b,c        install only these skills (default: all)
  --copy                copy instead of symlink (for setups without symlinks; re-run to update)
  --force               replace entries this repo did not install (they are backed up first)
  --instructions FILE   add or refresh the routing snippet in FILE (e.g. ~/.codex/AGENTS.md);
                        repeatable; with --uninstall, remove it
  --instructions-only FILE
                        like --instructions FILE, without defaulting to ~/.agents/skills
  --uninstall           remove only what this repo installed (with only --instructions,
                        just remove the snippet; add a destination to remove skills too;
                        with --vibe, also remove its snippet block and plugin link or
                        copy — the installed CLI stays)
  --dry-run             print what would happen, change nothing
  -h, --help            show this help

Symlinks point into $REPO, so 'git pull' updates every harness at once.

Links this installer made through earlier layouts (/agent-setup-vibe,
/opt/agent-setup-vibe, /opt/pi-packages/my-agent-setup-*) are migrated to
this checkout; anything else this repo did not install still needs --force.
EOF
}

die() {
	printf 'error: %s\n' "$*" >&2
	exit 1
}
warn() { printf 'warning: %s\n' "$*" >&2; }
say() { printf '%s\n' "$*"; }
run() {
	if [ "$dry" -eq 1 ]; then
		printf '[dry-run] %s\n' "$*"
	else
		"$@"
	fi
}

absolute() {
	case "$1" in
		/*) printf '%s\n' "$1" ;;
		*) printf '%s/%s\n' "$PWD" "$1" ;;
	esac
}

# Physical path of $1, resolving symlinks in the deepest existing ancestor.
physical() {
	local p="$1" rest=""
	while [ ! -d "$p" ]; do
		rest="/$(basename "$p")$rest"
		p="$(dirname "$p")"
	done
	printf '%s%s\n' "$(cd "$p" && pwd -P)" "$rest"
}

dests=()
instructions=()
instructions_only=0
selected=""
mode="link"
force=0
dry=0
uninstall=0
vibe=0

while [ "$#" -gt 0 ]; do
	case "$1" in
		--user) dests+=("$HOME/.agents/skills") ;;
		--claude) dests+=("$HOME/.claude/skills") ;;
		--project | --target | --skills | --instructions | --instructions-only)
			[ "$#" -ge 2 ] && [ -n "$2" ] || die "$1 needs a value"
			case "$1" in
				--project) dests+=("$(absolute "$2")/.agents/skills") ;;
				--target) dests+=("$(absolute "$2")") ;;
				--skills) selected="$2" ;;
				--instructions) instructions+=("$(absolute "$2")") ;;
				--instructions-only)
					instructions+=("$(absolute "$2")")
					instructions_only=1
					;;
			esac
			shift
			;;
		--copy) mode="copy" ;;
		--force) force=1 ;;
		--dry-run) dry=1 ;;
		--uninstall) uninstall=1 ;;
		--vibe) vibe=1 ;;
		-h | --help)
			usage
			exit 0
			;;
		*)
			usage >&2
			die "unknown option: $1"
			;;
	esac
	shift
done

# --vibe is a destination of its own: the shared skills, the routing snippet in
# ~/.vibe/AGENTS.md, and the plugin handled below.
if [ "$vibe" -eq 1 ]; then
	dests+=("$HOME/.agents/skills")
	instructions+=("$VIBE_INSTRUCTIONS")
fi

# Default destination, except when "--instructions-only FILE" is used, or "--uninstall --instructions FILE".
if [ "${#dests[@]}" -eq 0 ] && [ "$instructions_only" -eq 0 ] && { [ "$uninstall" -eq 0 ] || [ "${#instructions[@]}" -eq 0 ]; }; then
	dests=("$HOME/.agents/skills")
fi

all_skills=()
for dir in "$SKILLS_SRC"/*/; do
	if [ -f "$dir/SKILL.md" ]; then all_skills+=("$(basename "$dir")"); fi
done
[ "${#all_skills[@]}" -gt 0 ] || die "no skills found in $SKILLS_SRC"

skills=()
if [ -n "$selected" ]; then
	IFS=',' read -r -a requested <<<"$selected"
	for name in ${requested[@]+"${requested[@]}"}; do
		[ -n "$name" ] || continue
		[ -f "$SKILLS_SRC/$name/SKILL.md" ] || die "unknown skill: $name (available: ${all_skills[*]})"
		skills+=("$name")
	done
	[ "${#skills[@]}" -gt 0 ] || die "--skills selected nothing"
else
	skills=("${all_skills[@]}")
fi

is_our_link() {
	[ -L "$1" ] || return 1
	case "$(readlink "$1")" in
		"$SKILLS_SRC"/*) return 0 ;;
		*) return 1 ;;
	esac
}

install_entry() {
	local src_root="$1" dest_dir="$2" name="$3"
	local target="$dest_dir/$name" src="$src_root/$name"
	if [ "$mode" = "link" ] && is_our_link "$target" && [ "$(readlink "$target")" = "$src" ]; then
		say "  unchanged $name"
		return 0
	fi
	if [ -e "$target" ] || [ -L "$target" ]; then
		if is_our_link "$target" || is_our_copy "$target"; then
			run rm -rf "$target"
		elif is_stale_managed_link "$target" "skills/$name"; then
			say "  migrating stale $name link ($(readlink "$target"))"
			run rm -rf "$target"
		elif [ "$force" -eq 1 ]; then
			backup "$target"
		else
			warn "skipped $target: it exists and was not installed from this repo (use --force to back it up and replace it)"
			failures=$((failures + 1))
			return 0
		fi
	fi
	if [ "$mode" = "link" ]; then
		run ln -s "$src" "$target"
		say "  linked $name"
	else
		run cp -R "$src" "$target"
		if [ "$dry" -eq 1 ]; then
			printf '[dry-run] write %s\n' "$target/$COPY_MARKER"
		else
			printf '%s\n' "$REPO" >"$target/$COPY_MARKER"
		fi
		say "  copied $name"
	fi
}


is_our_copy() {
	[ -d "$1" ] && [ ! -L "$1" ] && [ -f "$1/$COPY_MARKER" ] &&
		[ "$(cat "$1/$COPY_MARKER")" = "$REPO" ]
}

# --- migration of stale managed links from prior layouts ----------------------
# Earlier release layouts installed the skills and the plugin through absolute
# roots outside any checkout: /agent-setup-vibe, /opt/agent-setup-vibe, and
# /opt/pi-packages/my-agent-setup-*. A symlink into one of those roots is this
# installer's own work from an older layout even though it does not point into
# the current checkout, so it is migrated (removed and relinked) without
# demanding --force. The shape check below is the whole allowlist: any other
# link at the same names is a user's own and keeps the foreign-entry refusal.

# is_stale_managed_link <link> <managed-subpath>
# Exit 0 when <link> is a symlink whose recorded target is exactly
# <stale-root>/<managed-subpath> for one of the roots above - "skills/<name>"
# for a skill link, "vibe-plugin" for the plugin. One earlier layout nested
# the checkout one level deeper inside the /opt vibe root
# (/opt/agent-setup-vibe/my-agent-setup/...), so an exact alternative
# my-agent-setup/<managed-subpath> is accepted too - and only for that root,
# the layout that actually nested the checkout: the same my-agent-setup
# level under /agent-setup-vibe or /opt/pi-packages/my-agent-setup-* is not
# an old layout's link. The nested name must match exactly, so a look-alike
# directory (my-agent-setup-evil) and anything deeper than one level before
# the managed subpath are not stale-managed. Only the target string is
# examined, so a live and a dangling stale link behave the same, and a link
# into one of these roots that does not have the managed shape (or points
# anywhere else at all) is not stale-managed.
is_stale_managed_link() {
	[ -L "$1" ] || return 1
	local target rest
	target="$(readlink "$1")" && [ -n "$target" ] || return 1
	case "$target" in
		# The nested checkout existed only inside the /opt vibe root.
		/opt/agent-setup-vibe/*)
			rest="${target#/opt/agent-setup-vibe/}"
			[ "$rest" = "$2" ] || [ "$rest" = "my-agent-setup/$2" ]
			;;
		/agent-setup-vibe/*) [ "${target#/agent-setup-vibe/}" = "$2" ] ;;
		/opt/pi-packages/my-agent-setup-*)
			rest="${target#/opt/pi-packages/}"
			case "$rest" in
				# The package directory is a single path component, so
				# my-agent-setup-<id>/<subpath> - not anything deeper.
				my-agent-setup-*/*) [ "${rest#*/}" = "$2" ] ;;
				*) return 1 ;;
			esac
			;;
		*) return 1 ;;
	esac
}

backup_root="${XDG_STATE_HOME:-$HOME/.local/state}/agent-skills/backups/$(date +%Y%m%d-%H%M%S)"

backup() {
	local target="$1" slot
	slot="$backup_root/$(printf '%s' "$(dirname "$target")" | tr '/' '_')"
	run mkdir -p "$slot"
	run mv "$target" "$slot/"
	say "  backed up $target -> $slot/$(basename "$target")"
}

failures=0

install_skill() {
	install_entry "$SKILLS_SRC" "$1" "$2"
}

uninstall_skill() {
	local target="$1/$2"
	if is_our_link "$target" || is_our_copy "$target"; then
		run rm -rf "$target"
		say "  removed $2"
	elif [ -e "$target" ] || [ -L "$target" ]; then
		say "  left $2 (not installed from this repo)"
	fi
}

is_known_skill() {
	local known
	for known in "${all_skills[@]}"; do
		[ "$known" = "$1" ] && return 0
	done
	return 1
}

# Remove links and copies this repo made for skills that no longer exist in it.
prune_stale() {
	local entry
	for entry in "$1"/*; do
		[ -e "$entry" ] || [ -L "$entry" ] || continue
		is_known_skill "$(basename "$entry")" && continue
		if is_our_link "$entry" || is_our_copy "$entry"; then
			run rm -rf "$entry"
			say "  removed stale $(basename "$entry")"
		fi
	done
}

# --- Mistral Vibe (--vibe) -----------------------------------------------------

is_windows() {
	case "$(uname -s)" in
	MINGW* | MSYS* | CYGWIN*) return 0 ;;
	*) return 1 ;;
	esac
}

# Install the Mistral Vibe CLI with uv when 'vibe' is not on PATH. Non-fatal
# when the CLI cannot be installed on this machine (prints how to finish by
# hand — the skills, snippet, and plugin are still set up); fatal when an
# install was attempted and uv failed.
ensure_vibe_cli() {
	if command -v vibe >/dev/null 2>&1; then
		say "Vibe CLI already installed: $(command -v vibe)"
		return 0
	fi
	if ! command -v uv >/dev/null 2>&1; then
		if is_windows; then
			warn "uv was not found, so the Vibe CLI was not installed; the rest of --vibe is still set up"
			warn "install uv from PowerShell (irm https://astral.sh/uv/install.ps1 | iex), then re-run with --vibe"
			return 0
		fi
		say "Installing uv so the Vibe CLI can be installed (https://docs.astral.sh/uv/)"
		if [ "$dry" -eq 1 ]; then
			say "[dry-run] curl -LsSf https://astral.sh/uv/install.sh | sh"
		else
			command -v curl >/dev/null 2>&1 ||
				die "curl is required to install uv; install uv manually (https://docs.astral.sh/uv/) and re-run"
			curl -LsSf https://astral.sh/uv/install.sh | sh ||
				die "installing uv failed; install uv manually (https://docs.astral.sh/uv/) and re-run"
			PATH="$HOME/.local/bin:$PATH"
		fi
	fi
	say "Installing the Vibe CLI (mistral-vibe) with uv"
	if ! run uv tool install --python 3.14 mistral-vibe; then
		warn "uv could not install with Python 3.14; retrying with uv's default interpreter"
		run uv tool install mistral-vibe || die "uv tool install mistral-vibe failed"
	fi
	if command -v vibe >/dev/null 2>&1; then
		say "Vibe CLI installed: $(command -v vibe)"
	elif [ "$dry" -eq 1 ]; then
		warn "[dry-run] nothing was installed; a real run needs 'vibe' on this shell's PATH afterwards"
		warn "add uv's tool bin directory to PATH: export PATH=\"\$HOME/.local/bin:\$PATH\""
	else
		warn "mistral-vibe is installed, but 'vibe' is not on this shell's PATH"
		warn "add uv's tool bin directory to PATH: export PATH=\"\$HOME/.local/bin:\$PATH\""
	fi
}

# A plugin entry this repo made: a symlink on POSIX, a junction on Windows
# (junctions appear as symlinks to MSYS tools, so both are one readlink
# comparison), or a copy carrying the same marker file the skills use.
is_our_plugin() {
	if [ -L "$1" ] && [ "$(readlink "$1")" = "$PLUGIN_SRC" ]; then
		return 0
	fi
	is_our_copy "$1"
}

# Create the plugin link: a junction when Windows symlinks would need a
# privilege, a symlink elsewhere. cmd's mklink reads unquoted forward slashes
# as switches, so pass backslash Windows paths, one argument per path.
make_plugin_link() {
	local link="$1" target="$2" out
	if is_windows; then
		command -v cygpath >/dev/null 2>&1 ||
			die "cygpath is required to create the plugin junction on Windows; use --copy"
		if ! out="$(run cmd //c mklink //J "$(cygpath -w "$link")" "$(cygpath -w "$target")" 2>&1)"; then
			die "creating the plugin junction failed: $out
Use --copy to install a copy of the plugin instead."
		fi
		say "  linked plugin $PLUGIN_NAME (junction)"
	else
		if ! run ln -s "$target" "$link"; then
			die "ln -s failed for the plugin; use --copy to install a copy instead"
		fi
		say "  linked plugin $PLUGIN_NAME"
	fi
}

install_plugin() {
	local target="$PLUGIN_DST" src="$PLUGIN_SRC"
	if [ "$mode" = "link" ] && [ -L "$target" ] && [ "$(readlink "$target")" = "$src" ]; then
		say "  unchanged plugin $PLUGIN_NAME"
		return 0
	fi
	if [ -e "$target" ] || [ -L "$target" ]; then
		if is_our_plugin "$target"; then
			run rm -rf "$target"
		elif is_stale_managed_link "$target" "vibe-plugin"; then
			say "  migrating stale plugin link ($(readlink "$target"))"
			run rm -rf "$target"
		elif [ "$force" -eq 1 ]; then
			backup "$target"
		else
			warn "skipped $target: it exists and was not installed from this repo (use --force to back it up and replace it)"
			failures=$((failures + 1))
			return 0
		fi
	fi
	run mkdir -p "$PLUGIN_DST_DIR"
	if [ "$mode" = "copy" ]; then
		run cp -R "$src" "$target"
		if [ "$dry" -eq 1 ]; then
			printf '[dry-run] write %s\n' "$target/$COPY_MARKER"
		else
			printf '%s\n' "$REPO" >"$target/$COPY_MARKER"
		fi
		say "  copied plugin $PLUGIN_NAME"
	else
		make_plugin_link "$target" "$src"
	fi
}

uninstall_plugin() {
	local target="$PLUGIN_DST"
	if is_our_plugin "$target"; then
		run rm -rf "$target"
		say "  removed plugin $PLUGIN_NAME"
	elif [ -e "$target" ] || [ -L "$target" ]; then
		say "  left plugin $PLUGIN_NAME (not installed from this repo)"
	fi
}

for dest in ${dests[@]+"${dests[@]}"}; do
	if [ -L "$dest" ] && [ ! -e "$dest" ]; then
		die "$dest is a dangling symlink; remove or fix it and re-run"
	fi
	case "$(physical "$dest")" in
		"$REPO" | "$REPO"/*) die "$dest resolves inside this repository; choose a directory outside $REPO" ;;
	esac
	if [ "$uninstall" -eq 1 ]; then
		say "Uninstalling from $dest"
		[ -d "$dest" ] || {
			say "  nothing to do"
			continue
		}
		for name in "${skills[@]}"; do uninstall_skill "$dest" "$name"; done
		prune_stale "$dest"
	else
		say "Installing to $dest ($mode)"
		[ -d "$dest" ] || run mkdir -p "$dest"
		for name in "${skills[@]}"; do install_skill "$dest" "$name"; done
		prune_stale "$dest"
	fi
done

# Rewrite FILE with the snippet block added or refreshed in place, or removed.
# Writes through any symlink and keeps the file's permissions.
update_instructions() {
	local file="$1" state tmp
	if [ ! -e "$file" ]; then
		if [ "$uninstall" -eq 1 ]; then
			say "Instructions: $file does not exist, nothing to remove"
			return 0
		fi
		run mkdir -p "$(dirname "$file")"
		[ "$dry" -eq 1 ] || : >"$file"
	fi
	[ -f "$file" ] || [ "$dry" -eq 1 ] || die "$file is not a regular file"
	state="none"
	if [ -f "$file" ]; then
		state="$(awk -v b="$BEGIN_MARK" -v e="$END_MARK" "$AWK_NORM"'
			{ l = norm($0) }
			l == b { if (seen || open) bad = 1; open = 1; seen = 1; next }
			l == e { if (!open) bad = 1; open = 0 }
			END { print (bad || open) ? "bad" : (seen ? "one" : "none") }' "$file")"
	fi
	[ "$state" != "bad" ] || die "$file has misordered, unbalanced, or repeated agent-skills markers; fix them by hand"
	if [ "$dry" -eq 1 ]; then
		if [ "$uninstall" -eq 1 ]; then
			say "[dry-run] remove the agent-skills block from $file"
		else
			say "[dry-run] add or refresh the agent-skills block in $file"
		fi
		return 0
	fi
	tmp="$(mktemp "${TMPDIR:-/tmp}/agent-skills.XXXXXX")"
	if [ "$uninstall" -eq 1 ]; then
		awk -v b="$BEGIN_MARK" -v e="$END_MARK" "$AWK_NORM"'
			{ l = norm($0) }
			l == b { skip = 1; next }
			skip && l == e { skip = 0; next }
			skip { next }
			{ lines[++n] = $0 }
			END {
				while (n > 0 && norm(lines[n]) == "") n--
				for (i = 1; i <= n; i++) print lines[i]
			}' "$file" >"$tmp"
		say "Instructions: removed the agent-skills block from $file"
	else
		# Match the file's line endings so a CRLF file stays CRLF.
		awk -v b="$BEGIN_MARK" -v e="$END_MARK" -v snippet="$SNIPPET" -v loc="$skills_location" "$AWK_NORM"'
			NR == 1 && /\r$/ { eol = "\r" }
			function emit(   i) {
				print b eol
				for (i = 1; i <= m; i++) print block[i] eol
				if (loc != "") {
					print "" eol
					print "Skill files: `" loc "/<name>/SKILL.md`." eol
				}
				print e eol
			}
			BEGIN { while ((getline line < snippet) > 0) block[++m] = line }
			{ l = norm($0) }
			l == b { emit(); skip = 1; done = 1; next }
			skip && l == e { skip = 0; next }
			skip { next }
			{ print; last = l; n++ }
			END {
				if (!done) {
					if (n > 0 && last != "") print "" eol
					emit()
				}
			}' "$file" >"$tmp"
		say "Instructions: added or refreshed the agent-skills block in $file"
	fi
	cat "$tmp" >"$file"
	rm -f "$tmp"
}

skills_location=""
if [ "${#instructions[@]}" -gt 0 ]; then
	# Name the first destination in the block so harnesses without native skill discovery can find the files.
	[ "${#dests[@]}" -eq 0 ] || skills_location="${dests[0]}"
	if [ -z "$skills_location" ] && [ "$instructions_only" -eq 0 ]; then
		skills_location="$HOME/.agents/skills"
	fi
	case "$skills_location" in
		"$HOME"/*) skills_location="~${skills_location#"$HOME"}" ;;
	esac
	for file in "${instructions[@]}"; do update_instructions "$file"; done
fi

if [ "$vibe" -eq 1 ]; then
	if [ "$uninstall" -eq 1 ]; then
		say "Uninstalling the Vibe plugin from $PLUGIN_DST_DIR"
		uninstall_plugin
		say "Note: the Vibe CLI is left installed; remove it with: uv tool uninstall mistral-vibe"
	else
		ensure_vibe_cli
		say "Installing the Vibe plugin to $PLUGIN_DST_DIR"
		install_plugin
	fi
fi

if [ "$failures" -gt 0 ]; then
	die "$failures installation(s) were skipped because of existing entries; see the warnings above"
fi
