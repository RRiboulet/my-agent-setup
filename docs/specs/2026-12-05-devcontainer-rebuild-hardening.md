# Devcontainer rebuild hardening for my-agent-setup >= 3.0.0

## Objective

Four devcontainers on this host (pupkeep, analytics-agent, lol-dataset, my-agent-setup) build against the my-agent-setup kit. The kit removed the Mistral Vibe layer in v3.0.0 (2026-12-02) and the /explore extension in v3.1.0; the latest tag is v3.1.0. Since v3.0.0:

- pupkeep still asserts files the kit no longer ships, so its next rebuild fails before postCreate even runs.
- lol-dataset installs the pi CLI `@latest` with no version record, so no two builds are alike.
- The four repos maintain four drifting copies of the same postCreate seeding logic, which has already caused repeated volume-ownership and dangling-symlink rebuild failures (session evidence 2026-11-01 through 2026-12-03).
- No rebuild is ever verified end-to-end (docker is policy-blocked in agent workers), so fixes ship unproven and the same failures recur.

This spec makes every container reproducible, rebuildable against kit >= 3.0.0, and verifiable.

## Current behavior

Evidence gathered read-only from the repos and session transcripts:

1. **pupkeep is dead on arrival at kit >= 3.0.0.** The Dockerfile asserts the kit's `vibe-plugin/plugin.json` exists in the baked clone; the version-checker enforces that assertion plus the postCreate seed-vibe call; postCreate invokes the kit's `install.sh --vibe`. The kit's v3.0.0 changelog removed the vibe-plugin directory, the seed-vibe kit script, the `--vibe` install option, and the `mistral-vibe` pinning subject. pupkeep's version policy is `latest`, which now resolves to v3.1.0 — a clone without any of those files. The build fails at the assertion layer.
2. **lol-dataset's pi CLI is unpinned.** The runtime is installed `@latest` from npm with no version record anywhere in the tree, and two different code paths resolve versions (an inline Dockerfile fallback and an initializeCommand resolver writing a `.resolved` record). Two builds a week apart ship different CLIs; this is the same failure class as the previously-filed mixed-npm-family issue.
3. **The shared pi-config volume fails postCreate in two known ways.** (a) It can arrive root-owned, so every write fails EACCES under `set -e` and aborts postCreate before the chown that would fix it (fixed on one branch by chown-before-seed ordering, but ordering still varies across the four postCreates). (b) It can carry dangling symlinks from the retired shared-state experiment, which kills `cp` through the link; the guard added for this (kit issue #241) exists only in analytics-agent's postCreate.
4. **Four copies of the same setup logic, drifting.** chown, zsh/Powerlevel10k, theme merge, trust.json merge, clipboard shim, gh section, and model-catalog refresh are near-identical blocks maintained independently in all four `.devcontainer/` trees, with three different version-policy generations, three different git-identity policies, and one repo (analytics-agent) missing the system-wide git credential helper entirely while its feature lock pins older feature versions than its siblings.
5. **my-agent-setup's own container demands a phantom record.** Its postCreate asserts a `my-agent-setup.resolved` record although the container installs no my-agent-setup package (the checkout is the package); a fresh clone or direct docker build fails postCreate on a file whose absence changes nothing.
6. **Nothing verifies a rebuild.** The `devc` CLI has up/rebuild/stop/doctor but no smoke or verify mode; no CI job for three of the four repos builds the devcontainer (pupkeep's is the only one).

## Required behavior

Numbered so tickets and tests can cite them:

- **R1 — pupkeep builds at kit latest.** `devc rebuild pupkeep` succeeds with the version policy resolving to v3.1.0, and no Vibe references remain anywhere in its devcontainer definition (Dockerfile, postCreate, version-checker subjects, compose volumes, devcontainer.json environment).
- **R2 — lol-dataset is reproducible.** The pi CLI adopts the policy/record model; exactly one resolution path exists; two consecutive builds report the same `pi --version`; a build attempted without the resolution step fails fast with a message naming the fix.
- **R3 — poisoned-volume survival.** Every repo's postCreate completes when the pi-config volume arrives root-owned and/or carrying dangling shared-state symlinks; seeding converges and is idempotent (a second run changes nothing).
- **R4 — one owner for shared setup logic.** The shared postCreate blocks are hosted canonically in my-agent-setup and consumed identically by all four repos; drift between any repo's copy and the canonical copy is detected by an offline check that names the repo.
- **R5 — analytics-agent parity.** Push-over-https works from inside a rebuilt container (system-wide git credential helper, matching the other three); the github-cli feature is pinned and the devcontainer feature lock matches sibling pins.
- **R6 — rebuild verification exists.** A verify step (devc subcommand or equivalent) runs after rebuild, re-executes the version assertions, and reports the installed kit tag and pi version; misconfigured pins make it exit non-zero with a message naming the fix.
- **R7 — no phantom requirements.** my-agent-setup's postCreate no longer requires a record with no consumer, or the record gains a real consumer; a fresh clone builds/up cleanly.

## Non-goals

- The Docker 29 buildx-bake `--allow=fs.read` entitlement failure (root cause never pinned; separate investigation).
- Moving project test suites out of postCreate (pupkeep runs its suite there; policy change is separate).
- Hardening curl|bash installers (NodeSource, uv, gh keyring). Recorded as future work; the cloudflared SHA-256 pin inside pupkeep is the in-repo precedent.
- GH_TOKEN-via-containerEnv posture, the shared credential bind-mount model, and NOPASSWD sudo — devcontainer-standard, unchanged here.
- Harness/session friction items (subagent resume API, worker turn ceilings, discovery tool registration) — already addressed in the kit's Unreleased changelog.

## Constraints

- Offline checkers stay offline; CI must not gain network-dependent steps.
- The devc config-stamp hash covers `.devcontainer/*.sh` only; any script moved out of `.devcontainer/` must be added to the hash inputs, or config changes will silently not invalidate caches.
- Dangling-symlink pruning must stay exact-match (only links that readlink exactly to shared-state paths); never delete unknown links.
- All seed writes atomic (staged temp + rename) — the established repo pattern; umask 077, dir 700, files 600 discipline on shared credential state.
- Keep the no-docker-socket / no-DinD posture; published ports stay loopback-bound.
- Version resolution touches the network only at initializeCommand time; build layers consume recorded state and never resolve.
- The my-agent-setup self-container uses the checkout's `.pi/` rather than a package clone; any shared-script home must work there too.

## Design decisions

- **D1 — Retire Vibe (recommended) rather than pin the kit to <= v2.x.** The kit removed Vibe deliberately ("pi is now the only runtime"); pinning would freeze pupkeep out of every kit feature since v3.0.0. Retirement removes the mistral-vibe subject, the vibe assertions, the seed-vibe call, VIBE_HOME/MISTRAL_API_KEY env, and the vibe volume. Alternative rejected: pinning to a v2.x tag, which preserves Vibe but blocks all kit progress (owner decision, see A1).
- **D2 — One version-policy model.** The pupkeep `.version`-policy + `.resolved`-record + assert-gate model becomes the standard for both subjects (pi-cli, my-agent-setup) in all four repos. analytics-agent gains a resolver and records instead of hardcoded Dockerfile ARGs, and its `ln -sfn` versioned-clone shape converges on the stable-real-path model that pupkeep's checker already enforces. lol-dataset's inline Dockerfile fallback is deleted in favor of the initializeCommand resolver.
- **D3 — A guarded volume-prep contract, hosted in the kit.** One idempotent step, run first in every postCreate: repair ownership before any write, prune exact-match dangling shared-state links, then seed atomically. Tested by extending the existing shared-pi-state test pattern to a poisoned scratch volume.
- **D4 — Shared blocks stay vendored under `.devcontainer/`, with an offline drift check.** The kit hosts canonical copies; consumers keep thin vendored copies (so the devc stamp keeps covering them) and an offline check hashes each consumer copy against the canonical one and names the repo on mismatch. Runtime sourcing from the baked clone was rejected: the my-agent-setup self-container has no clone, and scripts outside `.devcontainer/` would be invisible to the stamp hash.
- **D5 — analytics parity by reuse, not invention.** The same system-wide credential-helper registration the other three images already carry, plus a pinned github-cli feature and a lock refresh.
- **D6 — Verification lands in devc.** A `devc verify` subcommand (run after up/rebuild: re-run assertion gates, report installed versions, surface warn-only steps as warnings) rather than a CI-only path, because docker-requiring verification must run on the host where agent workers are docker-blocked. CI devcontainer build jobs follow pupkeep's existing precedent where CI exists.

## Test seams

- Highest, existing: `devc rebuild <repo>` end-to-end on the host (the only place docker is available). Prior art: pupkeep's CI devcontainer job builds the image and runs postCreate against pre-resolved records.
- Offline wiring: the existing `assert-agent-version-record.sh` and `check-agent-versions.sh` gates (exit 1, message names the drift) — extended to the unified subject set; the D4 drift check uses the same failure-report pattern.
- Script-level: the existing shared-pi-state test suite, extended to the D3 contract — poison a scratch dir (root-owned entries + dangling links), run prep, assert convergence; re-run, assert byte-identical.
- Resolver idempotency: the existing documented property (same inputs produce byte-identical records) is preserved for the newly adopted subjects.

## Acceptance criteria

- [ ] R1: `devc rebuild pupkeep` succeeds with the version policy at `latest`; a case-insensitive grep for vibe across pupkeep's devcontainer definition returns only historical/uninstall-cleanup paths; the version-checker passes with the reduced subject set.
- [ ] R1: pupkeep's CI devcontainer job is green.
- [ ] R2: two consecutive lol-dataset builds report the same `pi --version`; a pi-cli record exists; a build attempted without resolution fails with a message naming the resolver fix.
- [ ] R3: each of the four repos completes a rebuild against a poisoned pi-config volume (root-owned directories, dangling shared-state symlinks); a second run converges without changes.
- [ ] R4: the offline drift check passes on all four repos; deliberately editing one repo's shared block makes it fail naming that repo and the canonical copy.
- [ ] R5: from inside a rebuilt analytics-agent container, `git push` over https succeeds; the feature lock matches sibling pins (common-utils and github-cli versions consistent across repos).
- [ ] R6: `devc verify <repo>` (or equivalent) exits 0 after rebuild on all four and prints the resolved kit tag and pi version; a deliberately wrong pin makes it exit non-zero naming the fix.
- [ ] R7: a fresh clone of my-agent-setup comes up via `devc up` with no phantom-record failure.

## Verification

Host-run (docker is policy-blocked in agent workers):

1. Per repo: `devc rebuild <name>` then the verify step; expect exit 0 and printed kit tag + pi version.
2. Poisoned-volume pass: pre-create the volume state (root-owned dirs, dangling shared-state links), rebuild, re-run the verify step.
3. Offline per repo: run the version-checker script; expect exit 0 (CI parity).
4. Reproducibility: rebuild lol-dataset twice; compare `pi --version` and records.
5. Push test: inside the rebuilt analytics container, push a trivial commit over https.
6. Drift check across all four repos; expect exit 0, then a deliberate single-repo edit to confirm it bites.
7. Fresh-clone fail-fast: direct `docker build` without initializeCommand fails with a message naming the resolver (pupkeep, lol-dataset, my-agent-setup).

## Open assumptions

- **A1 (risky, owner decision):** Vibe is retired in pupkeep, not preserved by pinning the kit to a v2.x tag. If any workflow still needs Mistral Vibe, pin instead and treat R1's alternative as the requirement. Owner confirms.
- **A2 (risky, owner decision):** the shared `~/.pi/shared-agent-state` bind mount is kept (pupkeep, lol-dataset) rather than retired as analytics did; D3 must make it safe. Owner confirms.
- **A3:** direct `docker build` without initializeCommand remains unsupported-by-design (fail-fast with a named fix) rather than baking resolution into the build. Maintainer of the devc workflows confirms.
- **A4:** refreshing analytics' feature lock (common-utils 2.5.7 -> 2.7.1, github-cli 1.1.0 -> 1.1.3) has no behavioral change for its zsh/config surface. Low risk; confirmed by the R5 rebuild.
- **A5:** `devc verify` is the right home for verification (vs CI-only). Reversible; revisit if CI gains docker everywhere.
