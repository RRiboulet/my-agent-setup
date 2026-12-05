# Canonical devcontainer library

The kit's single home for the shared devcontainer blocks its consumer repos
(pupkeep, analytics-agent, lol-dataset, my-agent-setup) currently maintain as
four drifting copies. Spec:
`docs/specs/2026-12-05-devcontainer-rebuild-hardening.md` (R3, R4, D3, D4);
decision A2 stands: the shared `~/.pi/shared-agent-state` bind mount stays,
and the guarded volume-prep contract below is what makes it safe.

Location rationale: `.devcontainer/kit/` keeps the library next to the
devcontainer definitions it serves. It is deliberately one level below
`.devcontainer/`, because `devc`'s config stamp hashes `.devcontainer/`
files at maxdepth 1 — for a consumer, the library itself is not part of its
container's config, so it must not move that stamp (the consumer's vendored
copies, under `.devcontainer/` proper, are what the stamp covers). The kit's
own repo is the exception, and deliberately so: its postCreate consumes the
blocks in place, so `devc`'s stamp hashes the library's block scripts too
(`bin/devc`, `cfg_hash` — host-side metadata like the test files and the
checker stay out). See "Consuming" for both shapes.

## Contents

| Script | Contract (one line) |
|---|---|
| `prepare-pi-config-volume.sh` | One idempotent pre-write step: repair volume ownership first, prune only symlinks that readlink EXACTLY to shared-state paths (never unknown links), scaffold 700 dirs / 600 files under umask 077, and create-if-missing seed files atomically (staged temp + rename). |
| `seed-zsh-p10k.sh` | Appends the three zsh/Powerlevel10k lines to `~/.zshrc` exactly once and installs `shell/p10k.zsh` + `shell/tmux.conf`. |
| `merge-theme.sh` | Copies the kokomi theme into `<agent>/themes/` and selects it via a jq temp+rename merge that never clobbers other settings. |
| `merge-trust.sh` | Adds the repo path to `<agent>/trust.json` by merge, never replace, atomically. |
| `install-osc52-clipboard.sh` | Installs the repo's OSC 52 shim to `/usr/local/bin` and symlinks it as `wl-copy`/`xclip`/`xsel`. |
| `gh-auth-section.sh` | Creates `GH_CONFIG_DIR` (with the older-image default) and prints the unauthenticated-gh notice. |
| `refresh-model-catalog.sh` | Warn-only `pi update --models` plus the judge-in-catalog check. |
| `drift-check.sh` | Offline report-only checker: hashes each consumer's vendored copy against the canonical one and names the repo on mismatch. |

## The guarded volume-prep contract (D3)

`prepare-pi-config-volume.sh <pi-config-volume-root> [--seed <name> <src>]...`
runs FIRST in every postCreate, before any other postCreate write:

1. **Ownership first.** A named volume can arrive root-owned (Docker copies
   the image's content into it, ownership included); repairing before any
   write is the ordering all four repos have already converged on, after
   measured `EACCES` failures under `set -e`.
2. **Exact-match link pruning only.** Dangling symlinks whose `readlink`
   target is byte-for-byte `/shared-pi-state/<name>` (the retired experiment)
   or `$PI_SHARED_STATE_DIR/<name>` are removed. A live link made on purpose,
   or a link to anywhere else, is never touched (analytics-agent's guard,
   kit issue #241).
3. **Atomic seeds, 077/700/600 discipline.** Every file this step writes is
   staged then renamed, created only when missing, mode 600; directories 700.

## Drift checking (D4, report-only)

```
bash .devcontainer/kit/drift-check.sh [--strict] /home/ubuntu/pupkeep \
	/home/ubuntu/analytics-agent /home/ubuntu/lol-dataset /home/ubuntu/my-agent-setup
```

Report-only by default: it exits 0 even with drift and enforces nothing.
`--strict` (exit 1 on mismatch/missing) is for CI the day enforcement lands
(tickets 04-07). A missing vendored copy is reported as `missing`, not as
drift, so repos not yet adopted stay honest without failing.

## Consuming (tickets 04-07)

Consumers vendor a byte-identical copy of each canonical block as
`<repo>/.devcontainer/<basename>.sh` — top level of `.devcontainer/`, so the
devc config stamp keeps covering it (the stamp hashes `.devcontainer/` files
at maxdepth 1). The vendorable set is the seven block scripts;
`drift-check.sh` and the `*.test.sh` files are library metadata and are
never vendored (the checker excludes itself from the comparison). Vendored copies are adopted one block per repo per ticket;
`drift-check.sh` reports both `missing` (not yet adopted) and `DRIFT`
(adopted but edited) without failing a build until enforcement is switched
on. Each consumer's postCreate then runs `bash
.devcontainer/prepare-pi-config-volume.sh /home/vscode/.pi` before anything
else writes, and calls the vendored blocks.

The kit's own repo (ticket 06) consumes a different way: it has nothing to
vendor — its postCreate calls `bash .devcontainer/kit/<block>.sh` in place —
so there is no copy to hash against itself, and the checker's self-consumer
mode (a consumer whose `.devcontainer/kit` IS the canonical directory) checks
adoption instead: every canonical block must still be consumed by the kit's
own postCreate, and `--strict` fails CI otherwise. Because the postCreate now
runs the library directly, `devc`'s config stamp covers the library's block
scripts, so a library edit rebuilds the kit's own container.

## Tests (offline, no docker)

```
sh .devcontainer/kit/prepare-pi-config-volume.test.sh
sh .devcontainer/kit/drift-check.test.sh
sh .devcontainer/kit/canonical-blocks.test.sh
```

The poisoned-volume suite pins the D3 contract on scratch dirs: root-owned
entries (real `sudo chown` where sudo is delegated, skipped and reported
otherwise), permission-locked entries, dangling exact-match links, and a
planted unknown symlink that must survive; a second prep run must converge
byte-identically.
