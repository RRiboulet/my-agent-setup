#!/usr/bin/env bash
set -euo pipefail

REPO=/workspace
DEV="$REPO/.devcontainer"
KIT="$DEV/kit"
# This container's own agent dir, on its private pi volume. It is not the shared
# `agent` dir any more: no other container mounts this volume. The name is the
# *project's*, matching the shape `bin/pi-agent-dir` gives a host checkout named
# after the repo — this checkout is not, since the repo is mounted at /workspace,
# so the script would compute `agent-workspace` there (see its header on naming).
# Nothing depends on the two agreeing: this dir is the container's own, and no
# host ever resolves it (README, "One copy of the extensions, never two").
AGENT_DIR=/home/vscode/.pi/agent
PROJECT_AGENT_DIR="${PI_CODING_AGENT_DIR:-$AGENT_DIR}"

# --- guarded pi-config volume preparation — FIRST, before anything writes ----
# The canonical volume-prep contract (spec R3/D3; the kit's own block, run in
# place from the library this repo hosts): repair the volume's ownership
# before any write — a fresh named volume can arrive root-owned (Docker copies
# the image's content into it, ownership included) and every write below
# would otherwise fail EACCES under `set -e` before the chown that would have
# fixed it; measured, not reasoned — prune only symlinks that readlink
# EXACTLY to shared-state paths, and seed atomically. The whole
# /home/vscode/.pi volume is repaired: PROJECT_AGENT_DIR lives under it, and
# the repo-specific store seeding (ensure-local-pi-stores.sh) writes there
# next. No --seed: the stores and settings this container needs are installed
# by its own blocks below, which carry the checks a generic seed cannot make
# (jq template validity, live-link handling).
bash "$KIT/prepare-pi-config-volume.sh" /home/vscode/.pi

# --- ownership of the repo bind mount ---
# prepare repairs the volume; the repo bind mount is a separate repair. A
# mount from a host whose uid differs from the container user is not writable
# by vscode, and the .pi/ writes that follow — plus every `git` / test run
# afterwards — need it to be.
sudo chown -R vscode:vscode "$REPO"

# --- version policy vs resolved record ---
# The checkout carries the pi CLI's policy (pi-cli.version: "latest" or an
# exact pin) and the record of the release this image's build installed
# (pi-cli.resolved). An exact policy that no longer matches its record means a
# pin moved without re-running resolve-agent-versions.sh: the CLI in the image
# and the checkout the skills seed from would disagree, so fail here, loudly,
# instead of seeding from a mixed-release checkout. A "latest" policy may
# differ from its record — the record froze one resolution; the registry has
# moved on since. A missing or empty file fails the same way: comparing to
# nothing ships a drifted setup silently. (assert-agent-version-record.sh;
# covered offline by assert-agent-version-record.test.sh.)
#
# The my-agent-setup subject this loop once also asserted was a phantom
# requirement: this container installs no my-agent-setup package — the
# checkout mounted at /workspace IS the package — so a fresh clone or direct
# docker build failed postCreate on a record whose absence changed nothing
# (spec R7, ticket 06). Consumer repos that install the kit as a package keep
# that subject in their own copies.
bash "$DEV/assert-agent-version-record.sh" pi-cli "$DEV"

# --- zsh + Powerlevel10k (canonical block, run in place) ---
# Appends the three zsh/Powerlevel10k lines to ~/.zshrc exactly once and
# installs shell/p10k.zsh + shell/tmux.conf. The common-utils feature creates
# ~/.zshrc before postCreate runs.
bash "$KIT/seed-zsh-p10k.sh" "$DEV"

# --- pi configuration ---
# The volume is private, so there is no shared agent dir to seed from any more.
# A committed template carries the enabled-model set and tool defaults this
# container starts with; it is written only when settings.json is missing, so a
# rebuild never overwrites a setting made in here. Provider/model selection stays
# with the harness's current session. The template deliberately has no
# `.packages`: this repo's checkout's `.pi/` is the single source of extensions
# and skills (README, "One copy of the extensions, never two").
mkdir -p "$PROJECT_AGENT_DIR"
# Volumes from the retired shared-state layout can contain dangling links to
# /shared-pi-state. Pi follows them and fails with ENOENT when their target is
# gone, so migrate those links and initialize the local stores before any pi
# command runs. Existing local credentials are preserved.
bash "$DEV/ensure-local-pi-stores.sh" "$PROJECT_AGENT_DIR"
if [ ! -f "$PROJECT_AGENT_DIR/settings.json" ]; then
  if command -v jq >/dev/null 2>&1 \
    && jq -e . "$DEV/pi/settings.json" >/dev/null 2>&1 \
    && jq . "$DEV/pi/settings.json" > "$PROJECT_AGENT_DIR/settings.json.tmp" \
    && [ -s "$PROJECT_AGENT_DIR/settings.json.tmp" ]; then
    mv "$PROJECT_AGENT_DIR/settings.json.tmp" "$PROJECT_AGENT_DIR/settings.json"
  else
    rm -f "$PROJECT_AGENT_DIR/settings.json.tmp"
    # A malformed or unreadable template must fail visibly: a 0-byte settings.json
    # would leave pi with no provider or model and look like a broken install.
    echo "postCreate: could not install $DEV/pi/settings.json into $PROJECT_AGENT_DIR" >&2
    exit 1
  fi
fi

# --- MCP server catalogue ---
# `mcp/` is this package's one list of MCP servers, and pi installs extensions and
# skills from a manifest but MCP configuration from nothing at all: without this,
# a fresh private volume is the one machine where the catalogue is missing. The
# seeding mode, not the merge: `--if-missing` creates the file only when it is
# absent, so the two files this repo ships cannot resurrect a server someone
# deleted here. This volume survives every rebuild, so from the first run on the
# file belongs to whoever uses the container, and a seed that merged would keep
# undoing their edits.
#
# PI_CODING_AGENT_DIR is passed explicitly because the module resolves the agent
# dir the way pi does — env first, then $HOME/.pi/agent — and in this container
# that fallback is a *different* directory: pi reads the dir devcontainer.json
# names, which is the one PROJECT_AGENT_DIR holds.
#
# A failure warns instead of exiting, the same posture as the model-catalog
# refresh below. The catalogue is a convenience: a container without it still
# starts sessions, whereas aborting here would take the trust entry, the theme and
# the git identity further down with it on every rebuild.
if ! PI_CODING_AGENT_DIR="$PROJECT_AGENT_DIR" node "$REPO/tools/mcp-catalogue.mjs" --if-missing; then
  echo "postCreate: could not seed the MCP catalogue into $PROJECT_AGENT_DIR; run 'node $REPO/tools/mcp-catalogue.mjs --if-missing' in this container to retry" >&2
fi

# Enforce the package-free invariant even on a volume migrated from the old
# shared layout: this container loads the checkout's `.pi/` only, never a package
# clone. Filter only this repo's entries so an unrelated package a user added is
# left alone.
if command -v jq >/dev/null 2>&1; then
  jq '
    if .packages then
      .packages = [.packages[]
        | select(((if type == "object" then (.source // "") else . end)
            | tostring | test("my-agent-setup") | not))]
      | if (.packages | length) == 0 then del(.packages) else . end
    else . end
  ' "$PROJECT_AGENT_DIR/settings.json" > "$PROJECT_AGENT_DIR/settings.json.tmp" \
    && [ -s "$PROJECT_AGENT_DIR/settings.json.tmp" ] \
    && mv "$PROJECT_AGENT_DIR/settings.json.tmp" "$PROJECT_AGENT_DIR/settings.json" \
    || { rm -f "$PROJECT_AGENT_DIR/settings.json.tmp"; echo "postCreate: could not enforce the package-free settings in $PROJECT_AGENT_DIR" >&2; exit 1; }
fi

# --- project trust (canonical block, run in place) ---
# Project trust is what makes pi read /workspace/.pi/{settings.json, extensions,
# skills} at all. Without an entry here the container starts untrusted, and since
# no package is installed that means **no** extensions or skills: a silent empty
# agent rather than a broken one. The canonical merge adds the repo by
# merge-never-replace, atomically (temp file + rename).
bash "$KIT/merge-trust.sh" "$REPO" "$PROJECT_AGENT_DIR"

# --- theme (canonical block, run in place) ---
# Installs the kokomi theme into the agent dir's themes/ and selects it without
# clobbering the rest of the user's settings, atomically.
bash "$KIT/merge-theme.sh" "$DEV/pi/themes/kokomi-theme.json" "$PROJECT_AGENT_DIR"

# Note: extensions and skills live in "$REPO/.pi/" itself (that directory is
# gitignored). Do not link them from "$REPO/extensions" and "$REPO/skills" —
# those paths no longer exist, and "ln -sfn" would drop a dangling symlink
# *inside* the real directories.

# --- git identity ---
# Configure global git identity only when explicitly provided via environment
# variables, so the repository does not bake a personal identity into every
# container build.
if [ -n "${GIT_USER_NAME:-}" ]; then
  git config --global user.name "$GIT_USER_NAME"
fi
if [ -n "${GIT_USER_EMAIL:-}" ]; then
  git config --global user.email "$GIT_USER_EMAIL"
fi

# --- clipboard (canonical block, run in place) ---
# Installs the repo's OSC 52 shim under wl-copy/xclip/xsel: the host injects
# WAYLAND_DISPLAY and DISPLAY into the container, but neither socket exists
# here, so the outer terminal owns the clipboard through the shim.
bash "$KIT/install-osc52-clipboard.sh" "$DEV/shell/osc52-clipboard"

# --- gh (canonical block, run in place) ---
# Creates GH_CONFIG_DIR (defaulting it for an older image that lacks the
# Dockerfile ENV) and prints the unauthenticated-gh notice. The token arrives
# as GH_TOKEN from the host environment, never in git; git's credential helper
# is configured system-wide in the Dockerfile, so plain `git push` works
# without this.
bash "$KIT/gh-auth-section.sh"

# --- pi model catalogs (canonical block, run in place) ---
# A container with no network or no provider key cannot refresh and must still
# come up usable: hence a warning, not an exit. The keys arrive from the host
# environment, so this only has something to talk to when the host supplied them.
bash "$KIT/refresh-model-catalog.sh"

echo "pi coding-agent ready. Sessions persist in the private my-agent-setup-pi-config volume."
