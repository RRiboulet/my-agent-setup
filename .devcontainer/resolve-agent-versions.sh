#!/bin/sh
# Resolve the agent versions this devcontainer build installs, and record them.
#
# The canonical resolve/version kit (spec R3/R4). One subject, one version
# file in this directory, following the pi-agent-setup.version convention: a
# single line, either "latest" or an exact pin.
#
#   pi-cli.version  the pi coding agent CLI - npm dist-tags.latest
#                   (@earendil-works/pi-coding-agent)
#
# The kit's own container installs no my-agent-setup package: the checkout
# mounted at /workspace IS the package (README, "One copy of the extensions,
# never two"), so there is no release to resolve and no record anything
# consumes — the my-agent-setup subject this resolver once carried was a
# phantom requirement that failed a fresh clone on a file whose absence
# changed nothing (spec R7, ticket 06). Consumer repos that DO install the
# kit as a package keep the subject in their own copies of this resolver.
#
# "latest" queries the recorded registry at build time; an exact pin stays
# offline and deterministic. Every resolution lands in a <subject>.resolved
# file next to its version file, where the Dockerfile copies it from, so a
# changed resolution invalidates the cached install layer on the next rebuild.
# devcontainer.json's initializeCommand runs this script before the build. The
# records it writes are generated, gitignored build state - never committed -
# and authoritative for the build that follows: no install layer re-resolves
# inline, so a direct `docker build` that skips initializeCommand has no
# <subject>.resolved to install from and fails until this step creates it.
# Once the records exist, assert-agent-version-record.sh fails that build when
# an exact pin no longer matches its record.
#
# The records land together or not at all: resolutions stage in a
# temporary directory and move into place only after all subjects succeed, so a
# failing run never mixes fresh and stale records, and a successful re-run
# overwrites the records in place (idempotent).
#
set -eu

root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
devc="$root/.devcontainer"

subjects="pi-cli"
pi_package=@earendil-works/pi-coding-agent

fail() {
	printf 'resolve-agent-versions: %s\n' "$*" >&2
	exit 1
}

# read_version <file> - version files hold one line. Whitespace (a CRLF
# checkout, a trailing blank line) is tolerated; anything else fails here,
# naming the file, rather than surfacing as a confusing registry error.
read_version() {
	[ -f "$1" ] || fail "missing $1"
	tr -d '[:space:]' < "$1"
}

# valid_exact <subject> <value> - exit 0 iff value is a well-formed exact pin:
# bare semver, what the subject's registry prints.
valid_exact() {
	printf '%s\n' "$2" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$'
}

# resolve_latest <subject> - the recorded "latest" query for the subject,
# printed on stdout as a single clean token.
resolve_latest() {
	case $1 in
	pi-cli)
		value=$(npm view "$pi_package" version) ||
			fail "npm view $pi_package version failed"
		;;
	*) fail "unknown subject '$1'" ;;
	esac
	printf '%s\n' "$value" | tr -d '[:space:]'
}

stage="$devc/.resolve-agent-versions.tmp.$$"
trap 'rm -rf "$stage"' 0 HUP INT TERM
mkdir -p "$stage"

for subject in $subjects; do
	version_file="$devc/$subject.version"
	want=$(read_version "$version_file")
	case "$want" in
	latest)
		resolved=$(resolve_latest "$subject")
		;;
	*)
		valid_exact "$subject" "$want" ||
			fail "expected 'latest' or an X.Y.Z version in $version_file, got '$want'"
		resolved=$want
		;;
	esac
	# Validate the resolution too, not just the pin: a registry hiccup or a
	# parse drift must fail loudly here, never record junk.
	valid_exact "$subject" "$resolved" ||
		fail "$subject: '$want' resolved to invalid version '$resolved'"
	printf '%s\n' "$resolved" > "$stage/$subject.resolved"
	printf '%s: %s -> %s\n' "$subject" "$want" "$resolved"
done

# Move all records into place together. mv -f overwrites, so a re-run
# with unchanged inputs rewrites byte-identical records.
for subject in $subjects; do
	mv -f "$stage/$subject.resolved" "$devc/$subject.resolved"
done
