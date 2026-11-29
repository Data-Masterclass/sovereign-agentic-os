<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- Copyright 2026 Borek Data Ventures UG -->
# Releasing os-ui

**Rule:** no release reaches production unless the full CI passed on that exact commit, and
every deploy is followed by an automatic smoke test. Three things enforce it; one command
runs them all.

## The gate

| # | Gate | Where it lives | What stops |
|---|------|----------------|------------|
| 1 | Full CI on every push to `main` | `.github/workflows/ci.yml` (`push: main` + `pull_request`, same jobs) | nothing directly: it produces the green (or red) run the next gates read |
| 2 | The image build requires that green run | `.github/workflows/build-images.yml`, job `require-green-ci` | an `os-ui-v*` tag on a commit whose `ci.yml` or `license-gate.yml` push run on `main` is not `success` gets **no image** |
| 3 | The release script | `scripts/release.sh` | every step below |
| 4 | Green on dev | `.github/workflows/dev.yml`, job `dev-green`; read by `release.sh` | a commit whose dev deploy, smoke test or acceptance run was not green (or never ran) is not released: `NOT_GREEN_ON_DEV`. Until the dev environment exists, a local run passes `--no-dev-gate` (refused in CI). See [`ci-cd.md`](ci-cd.md) and [`dev-environment.md`](dev-environment.md) |

Gates 2 and 3 ask the same question through the same script, `scripts/lib/workflow-status.sh`:
*did the newest push run of each workflow, on this branch, for this SHA, conclude `success`?*
A PR run does not count: a rebase merge writes new commits, so what landed on `main` is a
different tree from what the PR tested.

## Releasing

```bash
./scripts/release.sh --dry-run 0.9.38     # every check, nothing changed — run this first
./scripts/release.sh 0.9.38               # the production release (--env prod is the default)
VALUES_OVERLAY=deploy/overlays/x.yaml ./scripts/release.sh 0.9.38   # with a values change
./scripts/release.sh --remote origin 0.9.38   # if your remote is not called `public`
./scripts/release.sh --env dev            # dev by hand: deploys the CI image main-<sha> of <remote>/main
```

### Before you run it from a fresh checkout or worktree

- **Build the chart's dependencies first:** `helm dependency build charts/sovereign-agentic-os`.
  The subchart `.tgz` files are git-ignored, so a new worktree has none. The capacity gate
  (`scripts/check-capacity.mjs`) renders the chart with `helm template`; outside CI it skips
  without the `.tgz` files, but `release.sh` runs it with `CI=true`, where a skip is a failure.
  `scripts/lib/helm-deps.sh charts/sovereign-agentic-os` also adds the chart repositories a new
  machine does not have yet.
- **Give the gateway parity check both clusters** (step 7 below). It reads dev's and production's
  live LiteLLM catalogs, so it needs `DEV_KUBECONFIG` and `PROD_KUBECONFIG` (or `KUBECONFIG`) in
  your shell, for example
  `DEV_KUBECONFIG=~/.kube/dmagosdev.yaml PROD_KUBECONFIG=~/.kube/config`. Without dev it stops
  the release with "could not read both environments". In `prod.yml` it reads dev through the
  `DEV_PARITY_KUBECONFIG` secret.

In order, stopping at the first failure:

1. You are on `main`, tracked files are unchanged, and `main` fast-forwards to `<remote>/main`.
2. The tag `os-ui-v<version>` is free, or already points at this exact commit (a resume).
3. `ci.yml` and `license-gate.yml` passed on the push to `main` for this SHA. Still running:
   it waits (`RELEASE_CI_WAIT_MINUTES`, 45).
4. Production only: `dev.yml`'s job `dev-green` passed for this SHA, and the image digest that
   dev run recorded is the only one that may reach production (`--no-dev-gate` skips this for a
   local run and is refused in CI).
5. `node scripts/check-structure.mjs`, `node scripts/check-consoles-not-public.mjs` and the
   capacity gate (`scripts/check-capacity.mjs`, the rendered chart within the node budget in
   `charts/sovereign-agentic-os/capacity.yaml`) pass.
6. No cloud-sync duplicate (`* 2`, `* 2.*`) under `os-ui/`.
7. Production only: the gateway parity check (below), before anything is tagged or deployed.
8. It tags the SHA, pushes the tag and waits for `build-images.yml` to pass for it.
9. `./scripts/deploy.sh --from-registry <version>` (backup gate, values from the live release,
   `VALUES_OVERLAY` passed through). Skipped if os-ui already runs `<version>`.
10. `./scripts/smoke-test.sh --expect-tag <version>`.

`--env dev` runs steps 1, 3, 5 and 6, then deploys `main-<sha>` to the dev cluster and smoke-tests it
there; every merge to `main` already does this in `.github/workflows/dev.yml`.

### The gateway parity check, and when to skip it

Before the production deploy, `release.sh` runs `scripts/check-gateway-parity-live.mjs`
(read-only, never a key): it compares the models, provider model, `api_base`, limits, prices,
`supports_*` flags and role aliases of dev's and production's live LiteLLM. A difference stops the
release and names it. Details: [`docs/components/litellm.md`](../components/litellm.md),
"Dev-vs-prod parity: checked".

**Dev and production may use different gateway models (owner decision, 2026-11-29).** Models are
created by hand in each environment's LiteLLM, and a difference can be intended. Then the check
will always report it, and `--no-gateway-parity` is the way through: it skips the check and the
release output says so (`SKIPPED (--no-gateway-parity)`). Passing it is the owner's explicit
choice for that release, not a default; run the check by hand first so you know what differs.

The last line says how it ended: `RELEASE_<version>_OK`, `RELEASE_<version>_DRY_RUN_OK`, or
`RELEASE_<version>_STOPPED: <reason>`. Run it directly, never through a pipe (see
CONTRIBUTING.md). It is safe to re-run: an existing tag on the same commit is reused, and a
version that is already live is not deployed again (only smoke-tested).

## When it stops

| It says | Do this |
|---------|---------|
| `not on branch main` / `uncommitted changes` | `git checkout main`; commit or stash. |
| `local main has commits that are not on <remote>/main` | Those commits never went through CI. Open a PR, or `git reset --hard <remote>/main`. |
| `CI ... is RED` | Fix it with a PR. Release the new commit, never the red one. |
| `CI ... has not finished` | Wait, re-run. A commit whose run was **cancelled** (a newer push to `main` cancels the older run) is red: release the newer commit. |
| `already exists on another commit` | Versions are never reused. Pick the next one. |
| `check-structure` / `check-consoles-not-public` fails | Run the script by hand to see why; fix it with a PR. |
| `check-capacity.mjs fails` | Run `node scripts/check-capacity.mjs` to see why. In a fresh checkout it is usually the missing subchart `.tgz` files: `helm dependency build charts/sovereign-agentic-os`. Otherwise the chart needs more than the node budget: fix it with a PR. |
| `NOT_GREEN_ON_DEV` | The commit was not deployed and smoke-tested green on dev. Wait for, or fix, the `dev.yml` run of that SHA. |
| `the gateway parity check could not read both environments` | Export `DEV_KUBECONFIG` and `PROD_KUBECONFIG` (see above) and re-run. |
| `dev and prod gateway catalogs differ` | Create or fix the model in the environment that is behind ([`litellm.md`](../components/litellm.md), "Owner runbook"), or, if the difference is intended, re-run with `--no-gateway-parity` (owner's choice). |
| `cloud-sync duplicates` | Delete the listed `* 2` files. They are never tracked; they break `next build`. |
| `the image build ... is RED` | Read the `build-images` run. If the `require-green-ci` job failed, CI was not green: see above. |
| `deploy.sh failed` | Read its output. It stops before `helm upgrade` for most failures; then nothing changed. |
| `the smoke test failed` | The new version is live and something is wrong. Read the `FAIL` lines; if users are affected, roll back (below). |

## Rolling back

`release.sh` prints the Helm revision that was live before the deploy. Two ways back:

- **Preferred, the normal gate:** `./scripts/deploy.sh --from-registry <previous version>`.
  It takes a fresh backup and derives values like any deploy.
- **Emergency:** `helm --kube-context dmagenticos rollback agentic-os <revision> -n agentic-os`.
  Restores that revision's manifests **and values**. The backup taken by the failed deploy is
  minutes old, which is why this is acceptable in an emergency.

Then `./scripts/smoke-test.sh --expect-tag <previous version>`.

## The smoke test on its own

```bash
./scripts/smoke-test.sh                          # any time, read-only
./scripts/smoke-test.sh --expect-tag 0.9.18 --context dmagenticos --namespace agentic-os
```

It checks: os-ui and os-ui-worker on the tag and Ready; no CrashLoopBackOff or ImagePullBackOff
in the platform namespace (user-app pods are listed, not failed); `/api/health` 200 on the
public host; no Ingress to LiteLLM or Langfuse and their hostnames not served; the worker boot
line with `systems=hydrated`; the ClickHouse volume at least the chart's size; `model_info` on
every LiteLLM model. Hostnames and sizes come from the release values, never hard-coded.

## What deploy.sh now shows before it changes anything

`deploy.sh` derives the values from the live release, so a value the release already pins beats
a changed chart default, silently. It now prints three lists before the upgrade
(`scripts/lib/values-diff.py`): what this upgrade changes, which release values override the
chart default (to change one, use `VALUES_OVERLAY`), and which release values the chart does not
define. Secret-looking paths and non-plain values print as `(hidden)`.

## Tests

```bash
bash scripts/tests/release.test.sh       # release.sh + workflow-status.sh (real git, fake gh)
bash scripts/tests/smoke-test.test.sh    # smoke-test.sh (fake kubectl / helm / curl)
bash scripts/tests/values-diff.test.sh   # the deploy values diff
```

All three run in CI (`test-ui`).
