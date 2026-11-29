#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Borek Data Ventures UG
# =============================================================================
# release.test.sh — scripts/release.sh against fakes: no GitHub, no cluster, no network.
# =============================================================================
#   bash scripts/tests/release.test.sh
#
# Each case builds a throwaway "operator checkout" with a local bare repository as its `public`
# remote, so the git half is REAL git on real commits and tags (a stubbed git would only prove
# the script calls the commands it calls). gh, kubectl, helm, deploy.sh and smoke-test.sh are
# stubs that log their arguments: gh answers the workflow-run query from a file per branch, so
# a test decides what CI "said". check-structure.mjs, check-consoles-not-public.mjs and
# check-capacity.mjs are stubs in the throwaway tree, steered by FAKE_STRUCTURE_RC /
# FAKE_CONSOLES_RC / FAKE_CAPACITY_RC (the capacity stub fails unless release.sh sets CI=true).
set -uo pipefail
cd "$(dirname "$0")/../.." || exit 2
REPO=$PWD
# shellcheck source=scripts/tests/assert.sh
. scripts/tests/assert.sh
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
# Hermetic git: no user or system config (CI has no init.defaultBranch=main; a laptop usually
# does, which hid a broken fixture on the first CI run of this file).
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@example.invalid GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@example.invalid

# ---- stubs on PATH --------------------------------------------------------------------------
BIN=$TMP/bin; mkdir -p "$BIN"
cat > "$BIN/gh" <<'STUB'
#!/usr/bin/env bash
# gh api "repos/<r>/actions/runs?head_sha=..&event=push&branch=<b>&.." --jq ... -> runs-<b>.tsv
echo "gh $*" >> "$FAKE_LOG"
[ "${FAKE_GH_FAIL:-}" = 1 ] && exit 1
# gh api "repos/<r>/actions/runs/<id>/jobs..." --jq ... -> jobs-<id>.txt (the job's conclusion)
# gh run download <id> --repo <r> -n dev-tested-digest -D <dir> -> artifact-<id>.json
if [ "$1" = run ] && [ "$2" = download ]; then
  dir=''; prev=''; for a in "$@"; do [ "$prev" = -D ] && dir=$a; prev=$a; done
  [ -f "$FAKE_DIR/artifact-$3.json" ] || exit 1
  cp "$FAKE_DIR/artifact-$3.json" "$dir/dev-tested-digest.json"; exit 0
fi
run=$(printf '%s' "$2" | sed -n 's#.*/actions/runs/\([^/?]*\)/jobs.*#\1#p')
if [ -n "$run" ]; then cat "$FAKE_DIR/jobs-$run.txt" 2>/dev/null || true; exit; fi
branch=$(printf '%s' "$2" | sed -n 's/.*[?&]branch=\([^&]*\).*/\1/p')
# A runs-<b>.json fixture is the raw API answer: apply the script's OWN --jq filter to it with
# jq, so the newest-run-wins sort is tested too. A runs-<b>.tsv is the already-filtered answer.
if [ -f "$FAKE_DIR/runs-$branch.json" ]; then jq -r "$4" "$FAKE_DIR/runs-$branch.json"; exit; fi
cat "$FAKE_DIR/runs-$branch.tsv" 2>/dev/null || true
STUB
cat > "$BIN/kubectl" <<'STUB'
#!/usr/bin/env bash
echo "kubectl $*" >> "$FAKE_LOG"
case "$*" in *"get deploy os-ui"*) printf '%s' "${FAKE_LIVE_IMAGE:-}" ;; esac
STUB
cat > "$BIN/helm" <<'STUB'
#!/usr/bin/env bash
[ "$1" = version ] && { echo v4.2.2; exit 0; }   # helm-version-guard.sh
echo "helm $*" >> "$FAKE_LOG"
case "$*" in *history*) echo '[{"revision":414,"status":"deployed"}]' ;; esac
STUB
cat > "$BIN/deploy.sh" <<'STUB'
#!/usr/bin/env bash
echo "deploy $* overlay=${VALUES_OVERLAY:-none} EXPECT_DIGEST=${EXPECT_DIGEST:-none}" >> "$FAKE_LOG"
exit "${FAKE_DEPLOY_RC:-0}"
STUB
cat > "$BIN/smoke.sh" <<'STUB'
#!/usr/bin/env bash
echo "smoke $*" >> "$FAKE_LOG"
exit "${FAKE_SMOKE_RC:-0}"
STUB
cat > "$BIN/fake-registry" <<'STUB'
#!/usr/bin/env bash
# digest <ref> | copy <src> <dst> — a registry in a directory: one file per tag holding its digest.
# A ref by digest (<repo>@sha256:...) exists when some tag of the registry holds that digest.
reg=$FAKE_DIR/registry; mkdir -p "$reg"
key() { printf '%s' "$1" | tr '/:' '__'; }
case $1 in
  digest)
    case $2 in
      *@sha256:*) d=${2##*@}; grep -rlx "$d" "$reg" >/dev/null 2>&1 && echo "$d" || exit 1 ;;
      *) cat "$reg/$(key "$2")" 2>/dev/null || exit 1 ;;
    esac ;;
  copy)
    case $2 in *@sha256:*) echo "${2##*@}" > "$reg/$(key "$3")" ;; *) cp "$reg/$(key "$2")" "$reg/$(key "$3")" ;; esac
    echo "copy $2 $3" >> "$FAKE_LOG" ;;
esac
STUB
chmod +x "$BIN"/*
DEV_D=sha256:dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd
# dev_record <run id> [digest] — the dev run's dev-tested-digest artifact, and main-<SHA> in the registry.
dev_record() {
  printf '{"sha": "%s", "digest": "%s", "image": "x", "run_id": "%s"}\n' "$SHA" "${2:-$DEV_D}" "$1" > "$FAKE_DIR/artifact-$1.json"
  mkdir -p "$FAKE_DIR/registry"
  echo "${2:-$DEV_D}" > "$FAKE_DIR/registry/ghcr.io_data-masterclass_sovereign-os_os-ui_main-$SHA"
}

# ---- a fresh operator checkout per case ------------------------------------------------------
# new_checkout — sets OP (the checkout), SHA (public/main) and resets the fakes.
new_checkout() {
  rm -rf "$TMP/case"; mkdir -p "$TMP/case"
  export FAKE_DIR=$TMP/case/fake FAKE_LOG=$TMP/case/calls.log
  mkdir -p "$FAKE_DIR"; : > "$FAKE_LOG"
  git init -q --bare -b main "$TMP/case/public.git"
  OP=$TMP/case/op
  git init -q -b main "$OP"
  mkdir -p "$OP/scripts/lib" "$OP/os-ui"
  cp "$REPO/scripts/release.sh" "$OP/scripts/"
  cp "$REPO/scripts/lib/workflow-status.sh" "$REPO/scripts/lib/env-guard.sh" "$REPO/scripts/lib/promote-image.sh" "$REPO/scripts/lib/dev-digest.sh" "$OP/scripts/lib/"
  echo 'process.exit(Number(process.env.FAKE_STRUCTURE_RC || 0))' > "$OP/scripts/check-structure.mjs"
  echo 'process.exit(Number(process.env.FAKE_CONSOLES_RC || 0))' > "$OP/scripts/check-consoles-not-public.mjs"
  echo 'process.exit(process.env.CI === "true" ? Number(process.env.FAKE_CAPACITY_RC || 0) : 9)' > "$OP/scripts/check-capacity.mjs"
  # The live gateway parity check: FAKE_PARITY_RC 0 = same, 1 = differs, 2 = dev unreachable.
  echo 'console.log(process.env.FAKE_PARITY_RC === "1" ? "GATEWAY_PARITY_DIFFERS — lyceum-x: only on dev" : "GATEWAY_PARITY_OK"); process.exit(Number(process.env.FAKE_PARITY_RC || 0))' > "$OP/scripts/check-gateway-parity-live.mjs"
  echo 'export {}' > "$OP/os-ui/a.ts"
  git -C "$OP" add -A && git -C "$OP" commit -qm init
  git -C "$OP" remote add public "$TMP/case/public.git"
  git -C "$OP" push -q public main
  SHA=$(git -C "$OP" rev-parse HEAD)
}
# push_elsewhere — another checkout pushes a commit to public/main (so ours is behind).
push_elsewhere() {
  (set -e; cd "$TMP/case"; git clone -q public.git other; cd other
   echo b > os-ui/b.ts; git add -A; git commit -qm b; git push -q origin main) \
    || { echo "fixture: push_elsewhere failed" >&2; exit 1; }
}
# green_ci: CI AND the dev run are green for main (the normal state before a production release).
green_ci()    { printf 'ci.yml\tcompleted\tsuccess\tu1\nlicense-gate.yml\tcompleted\tsuccess\tu2\ndev.yml\tcompleted\tsuccess\tu4\t901\n' > "$FAKE_DIR/runs-main.tsv"
                echo success > "$FAKE_DIR/jobs-901.txt"; dev_record 901; }
# ci_only <dev.yml line or nothing>: CI green, dev as given.
ci_only()     { printf 'ci.yml\tcompleted\tsuccess\tu1\nlicense-gate.yml\tcompleted\tsuccess\tu2\n%b' "${1:-}" > "$FAKE_DIR/runs-main.tsv"; }
green_build() { printf 'build-images.yml\tcompleted\tsuccess\tu3\n' > "$FAKE_DIR/runs-os-ui-v$1.tsv"; }

# release <args...> — run the copy in $OP with the stubs; sets $out and $rc.
release() {
  out=$(cd "$OP" && PATH="$BIN:$PATH" WORKFLOW_POLL_SECONDS=0 RELEASE_CI_WAIT_MINUTES=0 \
        RELEASE_BUILD_WAIT_MINUTES=0 DEPLOY_SCRIPT=deploy.sh SMOKE_SCRIPT=smoke.sh \
        PROMOTE_TOOL="$BIN/fake-registry" GH_TOKEN=ghp_FAKE_TOKEN_MUST_NOT_PRINT bash scripts/release.sh "$@" 2>&1); rc=$?
}
remote_tag() { git -C "$TMP/case/public.git" rev-parse -q --verify "refs/tags/os-ui-v$1" || true; }

echo "== arguments"
new_checkout
release; rc_is "no version exits 2" 2
release --bogus 1.0.0; rc_is "unknown option exits 2" 2
release 'v1;rm'; check "a non-version is refused" "RELEASE_v1;rm_STOPPED" "$out"

echo "== --dry-run: every check, no change"
new_checkout; green_ci
git -C "$OP" reset -q --hard HEAD   # main == public/main
release --dry-run 1.0.0
rc_is "dry run exits 0" 0
check "dry run ends with DRY_RUN_OK" "RELEASE_1.0.0_DRY_RUN_OK" "$out"
check "dry run says it would tag" "would git tag os-ui-v1.0.0" "$out"
check "dry run says it would deploy" "would run deploy.sh --env prod --from-registry 1.0.0" "$out"
check "dry run says it would smoke-test" "would run smoke.sh --env prod --expect-tag 1.0.0" "$out"
holds "dry run pushes no tag" [ -z "$(remote_tag 1.0.0)" ]
absent "dry run does not deploy" "deploy --from-registry" "$(cat "$FAKE_LOG")"
absent "dry run does not smoke" "smoke " "$(cat "$FAKE_LOG")"
check "CI is asked about main for this exact SHA" "head_sha=$SHA&event=push&branch=main" "$(cat "$FAKE_LOG")"
absent "no token is printed" "ghp_FAKE_TOKEN" "$out"

echo "== --dry-run does not fast-forward"
new_checkout; green_ci
push_elsewhere
before=$(git -C "$OP" rev-parse HEAD)
release --dry-run 1.0.1
check "dry run reports the fast-forward it would do" "would fast-forward main" "$out"
holds "dry run leaves main where it was" [ "$(git -C "$OP" rev-parse HEAD)" = "$before" ]

echo "== the full release"
new_checkout; green_ci; green_build 1.1.0
push_elsewhere
SHA=$(git -C "$TMP/case/public.git" rev-parse main)
green_ci   # CI green for the NEW head
out=$(cd "$OP" && PATH="$BIN:$PATH" WORKFLOW_POLL_SECONDS=0 RELEASE_CI_WAIT_MINUTES=0 RELEASE_BUILD_WAIT_MINUTES=0 \
      DEPLOY_SCRIPT=deploy.sh SMOKE_SCRIPT=smoke.sh VALUES_OVERLAY=deploy/overlays/x.yaml PROMOTE_TOOL="$BIN/fake-registry" \
      bash scripts/release.sh 1.1.0 2>&1); rc=$?
rc_is "a green release exits 0" 0
check "it ends with RELEASE_<v>_OK" "RELEASE_1.1.0_OK" "$(echo "$out" | tail -1)"
holds "local main fast-forwarded to public/main" [ "$(git -C "$OP" rev-parse HEAD)" = "$SHA" ]
holds "the tag is pushed and points at the tested SHA" [ "$(remote_tag 1.1.0)" = "$SHA" ]
check "it waits on build-images for the tag" "branch=os-ui-v1.1.0" "$(cat "$FAKE_LOG")"
check "it deploys from the registry, passing VALUES_OVERLAY" "deploy --env prod --from-registry 1.1.0 overlay=deploy/overlays/x.yaml" "$(cat "$FAKE_LOG")"
check "it smoke-tests the version" "smoke --env prod --expect-tag 1.1.0" "$(cat "$FAKE_LOG")"
check "it records the Helm revision to roll back to" "Helm revision 414" "$out"

echo "== re-running after it is live is safe"
FAKE_LIVE_IMAGE=ghcr.io/x/os-ui:1.1.0@sha256:abc; export FAKE_LIVE_IMAGE
: > "$FAKE_LOG"
release 1.1.0; unset FAKE_LIVE_IMAGE
rc_is "a re-run exits 0" 0
check "a re-run resumes on the existing tag" "already points at" "$out"
check "a re-run does not deploy again" "already runs 1.1.0" "$out"
absent "deploy.sh was not called" "deploy --from-registry" "$(cat "$FAKE_LOG")"
check "the smoke test still runs" "smoke --env prod --expect-tag 1.1.0" "$(cat "$FAKE_LOG")"

echo "== the gates stop the release"
new_checkout; green_ci; echo dirty >> "$OP/os-ui/a.ts"
release 2.0.0; check "a dirty tree stops" "STOPPED: uncommitted changes" "$out"

new_checkout; green_ci; git -C "$OP" checkout -q -b feature
release 2.0.0; check "a branch other than main stops" "STOPPED: not on branch main" "$out"

new_checkout; green_ci; echo c > "$OP/os-ui/c.ts"; git -C "$OP" add -A; git -C "$OP" commit -qm local
release 2.0.0; check "local commits not on public/main stop" "STOPPED: local main has commits" "$out"

new_checkout; green_ci
release --remote nosuch 2.0.0; check "a wrong remote name says so" "pass --remote" "$out"

new_checkout; green_ci
git -C "$OP" remote rename public upstream
release --remote upstream --dry-run 2.0.0; check "--remote names another remote" "RELEASE_2.0.0_DRY_RUN_OK" "$out"

new_checkout
printf 'ci.yml\tcompleted\tfailure\tu1\nlicense-gate.yml\tcompleted\tsuccess\tu2\n' > "$FAKE_DIR/runs-main.tsv"
release 2.0.0
check "red CI stops" "STOPPED: CI (ci.yml + license-gate.yml) is RED" "$out"
holds "red CI pushes no tag" [ -z "$(remote_tag 2.0.0)" ]

new_checkout   # no runs at all: CI never ran (the old main) or has not started
release 2.0.0; check "missing CI stops as not finished" "CI (ci.yml + license-gate.yml) has not finished" "$out"

new_checkout; printf 'ci.yml\tin_progress\tnone\tu1\nlicense-gate.yml\tcompleted\tsuccess\tu2\n' > "$FAKE_DIR/runs-main.tsv"
release 2.0.0; check "running CI stops when the wait runs out" "CI (ci.yml + license-gate.yml) has not finished" "$out"

echo "== workflow-status.sh: the NEWEST run of each workflow decides (the real --jq filter)"
# run_json <ci conclusion, older> <ci conclusion, newer> — two ci.yml runs plus a green license-gate.
run_json() {
  cat > "$FAKE_DIR/runs-main.json" <<JSON
{"workflow_runs": [
 {"path": ".github/workflows/ci.yml", "status": "completed", "conclusion": "$2", "html_url": "new", "created_at": "2026-11-19T12:00:00Z"},
 {"path": ".github/workflows/license-gate.yml", "status": "completed", "conclusion": "success", "html_url": "lg", "created_at": "2026-11-19T10:00:00Z"},
 {"path": ".github/workflows/ci.yml", "status": "completed", "conclusion": "$1", "html_url": "old", "created_at": "2026-11-19T11:00:00Z"}
]}
JSON
}
ws() { out=$(PATH="$BIN:$PATH" bash "$REPO/scripts/lib/workflow-status.sh" --sha "$SHA" --branch main \
             --workflows "ci.yml license-gate.yml" 2>&1); rc=$?; }
new_checkout
run_json success failure; ws
rc_is "an older green run under a newer red one is RED" 1
run_json failure success; ws
rc_is "a newer green re-run over an older red one is GREEN" 0
run_json success cancelled; ws
check "a cancelled newest run is RED, by name" "WORKFLOWS_RED: ci.yml=cancelled" "$out"
out=$(bash "$REPO/scripts/lib/workflow-status.sh" --sha x 2>&1); rc=$?
rc_is "missing arguments exit 2" 2

new_checkout; green_ci; FAKE_GH_FAIL=1 release 2.0.0
check "an unreadable GitHub API stops" "could not read the workflow runs" "$out"

new_checkout; green_ci; git -C "$OP" tag os-ui-v2.0.0 HEAD~0
echo x > "$OP/os-ui/x.ts"; git -C "$OP" add -A; git -C "$OP" commit -qm x; git -C "$OP" push -q public main
git -C "$OP" push -q public refs/tags/os-ui-v2.0.0
release 2.0.0; check "a tag on another commit stops" "already exists on another commit" "$out"

new_checkout; green_ci; FAKE_STRUCTURE_RC=1 release 2.0.0
check "check-structure failing stops" "STOPPED: node scripts/check-structure.mjs fails" "$out"
new_checkout; green_ci; FAKE_CONSOLES_RC=1 release 2.0.0
check "check-consoles-not-public failing stops" "STOPPED: node scripts/check-consoles-not-public.mjs fails" "$out"
new_checkout; green_ci; FAKE_CAPACITY_RC=1 release 2.0.0
check "the capacity gate failing stops (WP-47)" "STOPPED: node scripts/check-capacity.mjs fails" "$out"

echo "== the gateway parity gate (dev and prod serve the same models)"
new_checkout; green_ci; FAKE_PARITY_RC=1 release 2.0.0
rc_is "a dev/prod gateway difference stops the release" 1
check "it names the difference" "lyceum-x: only on dev" "$out"
check "and says what to do" "STOPPED: dev and prod gateway catalogs differ" "$out"
absent "before the deploy" "deploy.sh --env prod" "$(cat "$FAKE_LOG")"
new_checkout; green_ci; FAKE_PARITY_RC=2 release 2.0.0
check "dev unreachable stops the release, clearly" "could not read both environments (dev unreachable?)" "$out"
new_checkout; green_ci; green_build 2.0.0; FAKE_PARITY_RC=2 release --no-gateway-parity 2.0.0
rc_is "--no-gateway-parity goes ahead" 0
check "and says loudly that it skipped" "SKIPPED (--no-gateway-parity)" "$out"

new_checkout; green_ci; mkdir -p "$OP/os-ui/tabs"; echo x > "$OP/os-ui/tabs/page 2.tsx"
release 2.0.0; check "a '* 2.*' duplicate under os-ui stops" "os-ui/tabs/page 2.tsx" "$out"
new_checkout; green_ci; mkdir -p "$OP/os-ui/core 2"
release 2.0.0; check "a '* 2' directory under os-ui stops" "os-ui/core 2" "$out"

new_checkout; green_ci; printf 'build-images.yml\tcompleted\tfailure\tu3\n' > "$FAKE_DIR/runs-os-ui-v2.0.0.tsv"
release 2.0.0
check "a red image build stops" "STOPPED: the image build (build-images.yml) is RED" "$out"
absent "a red image build deploys nothing" "deploy --from-registry" "$(cat "$FAKE_LOG")"

new_checkout; green_ci; green_build 2.0.0; FAKE_DEPLOY_RC=1 release 2.0.0
check "a failed deploy stops" "STOPPED: deploy.sh failed" "$out"
absent "a failed deploy is not smoke-tested" "smoke " "$(cat "$FAKE_LOG")"

new_checkout; green_ci; green_build 2.0.0; FAKE_SMOKE_RC=1 release 2.0.0
check "a failed smoke test stops" "STOPPED: the smoke test failed" "$out"
check "and prints the rollback command" "rollback agentic-os 414 -n agentic-os" "$out"

echo "== the dev gate: production gets only a commit that was green on dev (negative twins)"
new_checkout; green_ci; green_build 3.0.0
release 3.0.0
rc_is "a commit green on CI AND dev releases" 0
check "the dev run of this exact SHA was asked for" "dev environment for ${SHA:0:12}" "$out"

new_checkout; ci_only 'dev.yml\tcompleted\tfailure\tu4\n'; green_build 3.0.1
release 3.0.1
rc_is "a commit red on dev exits 1" 1
check "a commit red on dev is refused" "STOPPED: NOT_GREEN_ON_DEV: dev.yml is RED" "$out"
holds "a commit red on dev pushes no tag" [ -z "$(remote_tag 3.0.1)" ]
absent "a commit red on dev deploys nothing" "deploy " "$(cat "$FAKE_LOG")"

new_checkout; ci_only; green_build 3.0.2
release 3.0.2
check "a commit that never ran on dev is refused" "STOPPED: NOT_GREEN_ON_DEV: dev.yml has not finished (or never ran)" "$out"
absent "and deploys nothing" "deploy " "$(cat "$FAKE_LOG")"

new_checkout; ci_only 'dev.yml\tcompleted\tsuccess\tu4\t902\n'; echo skipped > "$FAKE_DIR/jobs-902.txt"; green_build 3.0.6
release 3.0.6
check "NEGATIVE TWIN: a dev run whose dev-green job was skipped (dev not enabled) is refused" "NOT_GREEN_ON_DEV: dev.yml is RED" "$out"
check "and the job is named" "dev.yml job dev-green: skipped" "$out"
absent "and deploys nothing" "deploy " "$(cat "$FAKE_LOG")"

new_checkout; ci_only 'dev.yml\tcompleted\tcancelled\tu4\n'; green_build 3.0.3
release 3.0.3
check "a dev run cancelled by a newer merge is not green" "NOT_GREEN_ON_DEV: dev.yml is RED" "$out"

new_checkout; ci_only; green_build 3.0.4
# A LOCAL run: the test itself runs under CI, so drop the CI markers for this one case.
out=$(cd "$OP" && env -u CI -u GITHUB_ACTIONS PATH="$BIN:$PATH" WORKFLOW_POLL_SECONDS=0 RELEASE_CI_WAIT_MINUTES=0 \
      RELEASE_BUILD_WAIT_MINUTES=0 DEPLOY_SCRIPT=deploy.sh SMOKE_SCRIPT=smoke.sh \
      bash scripts/release.sh --no-dev-gate 3.0.4 2>&1); rc=$?
rc_is "--no-dev-gate works for a local run while dev does not exist" 0
check "and says loudly that the gate was skipped" "dev gate SKIPPED" "$out"

new_checkout; ci_only; green_build 3.0.5
out=$(cd "$OP" && PATH="$BIN:$PATH" WORKFLOW_POLL_SECONDS=0 RELEASE_CI_WAIT_MINUTES=0 RELEASE_BUILD_WAIT_MINUTES=0 \
      DEPLOY_SCRIPT=deploy.sh SMOKE_SCRIPT=smoke.sh GITHUB_ACTIONS=true bash scripts/release.sh --no-dev-gate 3.0.5 2>&1); rc=$?
rc_is "--no-dev-gate in a workflow exits 1" 1
check "--no-dev-gate is refused in CI" "is refused in CI" "$out"
absent "and deploys nothing" "deploy " "$(cat "$FAKE_LOG")"

echo "== RELEASE_PROMOTE_IMAGE=1: the dev digest gets the version tag, no rebuild wait"
new_checkout; green_ci
out=$(cd "$OP" && PATH="$BIN:$PATH" WORKFLOW_POLL_SECONDS=0 RELEASE_CI_WAIT_MINUTES=0 RELEASE_BUILD_WAIT_MINUTES=0 \
      DEPLOY_SCRIPT=deploy.sh SMOKE_SCRIPT=smoke.sh RELEASE_PROMOTE_IMAGE=1 PROMOTE_TOOL="$BIN/fake-registry" \
      bash scripts/release.sh 3.1.0 2>&1); rc=$?
rc_is "a promoted release exits 0" 0
absent "it does not wait for a rebuild" "branch=os-ui-v3.1.0" "$(cat "$FAKE_LOG")"
holds "the version tag has the dev digest" [ "$(cat "$FAKE_DIR/registry/ghcr.io_data-masterclass_sovereign-os_os-ui_3.1.0")" = "$DEV_D" ]
check "it copies BY DIGEST, not from the tag" "copy ghcr.io/data-masterclass/sovereign-os/os-ui@$DEV_D " "$(cat "$FAKE_LOG")"
check "the deploy is told the tested digest" "EXPECT_DIGEST=$DEV_D" "$(cat "$FAKE_LOG")"

echo "== same digest, ENFORCED: the dev run's record decides, never the mutable tag (negative twins)"
new_checkout; green_ci; green_build 3.1.1
echo sha256:eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee > "$FAKE_DIR/registry/ghcr.io_data-masterclass_sovereign-os_os-ui_main-$SHA"
release 3.1.1
rc_is "NEGATIVE TWIN: main-<sha> overwritten after dev tested it exits 1" 1
check "it is refused as a moved tag" "MAIN_TAG_MOVED: main-$SHA now resolves to sha256:eeee" "$out"
holds "no tag is pushed" [ -z "$(remote_tag 3.1.1)" ]
absent "nothing is deployed" "deploy " "$(cat "$FAKE_LOG")"

new_checkout; green_ci; green_build 3.1.2; rm -f "$FAKE_DIR/artifact-901.json"
release 3.1.2
rc_is "NEGATIVE TWIN: a dev-green run without a digest record exits 1" 1
check "it is refused for want of a record" "NO_DEV_DIGEST" "$out"
absent "nothing is deployed" "deploy " "$(cat "$FAKE_LOG")"

new_checkout; green_ci; green_build 3.1.3
printf '{"sha": "0000000000000000000000000000000000000000", "digest": "%s"}\n' "$DEV_D" > "$FAKE_DIR/artifact-901.json"
release 3.1.3
check "NEGATIVE TWIN: a record for another commit is refused" "is for 000000000000" "$out"

new_checkout; green_ci; green_build 3.1.4
release 3.1.4
rc_is "the local path deploys with the recorded digest" 0
check "deploy.sh is told the tested digest" "EXPECT_DIGEST=$DEV_D" "$(cat "$FAKE_LOG")"

echo "== --phase: the prod workflow's three jobs"
new_checkout; green_ci
release --phase check 3.3.0
rc_is "check exits 0" 0
check "check prints the sha and the tested digest" "RELEASE_3.3.0_CHECKED sha=$SHA digest=$DEV_D" "$out"
holds "check pushes no tag" [ -z "$(remote_tag 3.3.0)" ]
absent "check deploys nothing" "deploy " "$(cat "$FAKE_LOG")"
out=$(cd "$OP" && PATH="$BIN:$PATH" WORKFLOW_POLL_SECONDS=0 RELEASE_CI_WAIT_MINUTES=0 DEPLOY_SCRIPT=deploy.sh SMOKE_SCRIPT=smoke.sh \
      RELEASE_PROMOTE_IMAGE=1 PROMOTE_TOOL="$BIN/fake-registry" bash scripts/release.sh --phase promote 3.3.0 2>&1); rc=$?
rc_is "promote exits 0" 0
holds "promote pushes the tag" [ "$(remote_tag 3.3.0)" = "$SHA" ]
absent "promote deploys nothing" "deploy " "$(cat "$FAKE_LOG")"
absent "promote runs no repository check (no npm needed)" "check-structure" "$out"
release --phase deploy 3.3.0
rc_is "deploy exits 0" 0
check "deploy deploys the tested digest" "deploy --env prod --from-registry 3.3.0 overlay=none EXPECT_DIGEST=$DEV_D" "$(cat "$FAKE_LOG")"
release --phase bogus 3.3.0; rc_is "an unknown phase is a usage error" 2

echo "== --sha: release the commit that passed dev while main moved on"
new_checkout; green_ci; green_build 3.2.0
old=$SHA
push_elsewhere
git -C "$OP" fetch -q public main
release --sha "$old" 3.2.0
rc_is "an older commit of main releases with --sha" 0
holds "the tag points at that commit" [ "$(remote_tag 3.2.0)" = "$old" ]
new_checkout; green_ci
echo z > "$OP/os-ui/z.ts"; git -C "$OP" add -A; git -C "$OP" commit -qm unmerged
release --sha "$(git -C "$OP" rev-parse HEAD)" 3.2.1
check "--sha of a commit not on main stops" "is not on public/main" "$out"

echo "== --env dev: no tag, deploys main-<sha> to dev"
new_checkout; green_ci
release --env dev
rc_is "a dev release exits 0" 0
check "it deploys the CI image of this commit to dev" "deploy --env dev --from-registry main-$SHA" "$(cat "$FAKE_LOG")"
check "it smoke-tests dev" "smoke --env dev --expect-tag main-$SHA" "$(cat "$FAKE_LOG")"
holds "it pushes no tag" [ -z "$(git -C "$TMP/case/public.git" tag)" ]
release --env dev 1.0.0; rc_is "--env dev with a version is a usage error" 2

echo "== --env hetzner-prod: the production gates, the STACKIT dev gate, never the dev mode"
new_checkout; green_ci
git -C "$OP" reset -q --hard HEAD
release --env hetzner-prod --first-install --dry-run 1.0.0
rc_is "a hetzner-prod dry run exits 0" 0
check "it would deploy to hetzner-prod, first install" "would run deploy.sh --env hetzner-prod --first-install --from-registry 1.0.0" "$out"
check "it would smoke-test hetzner-prod" "would run smoke.sh --env hetzner-prod --expect-tag 1.0.0" "$out"
check "the dev gate is dev.yml's green run (STACKIT dev, same SHA)" "dev tested" "$out"
check "the AX102 capacity budget is checked too" "check-capacity (AX102 budget, hetzner-prod): ok" "$out"
check "the parity gate is skipped loudly on the first install" "SKIPPED (--first-install)" "$out"
holds "it pushes no tag" [ -z "$(remote_tag 1.0.0)" ]
new_checkout; ci_only
release --env hetzner-prod 1.0.1
check "NEGATIVE TWIN: without a green dev run, hetzner-prod is refused" "NOT_GREEN_ON_DEV" "$out"
absent "and nothing is deployed" "deploy " "$(cat "$FAKE_LOG")"
new_checkout; ci_only
out=$(cd "$OP" && env -u CI -u GITHUB_ACTIONS PATH="$BIN:$PATH" WORKFLOW_POLL_SECONDS=0 RELEASE_CI_WAIT_MINUTES=0 \
      RELEASE_BUILD_WAIT_MINUTES=0 DEPLOY_SCRIPT=deploy.sh SMOKE_SCRIPT=smoke.sh \
      bash scripts/release.sh --env hetzner-prod --no-dev-gate 1.0.2 2>&1); rc=$?
rc_is "NEGATIVE TWIN: --no-dev-gate is refused for hetzner-prod, even locally" 1
check "with the reason" "hetzner-prod always needs the dev gate" "$out"
release --env prod --first-install 1.0.3; rc_is "NEGATIVE TWIN: --first-install with STACKIT prod is a usage error" 2
release --env hetzner-dev 1.0.4; rc_is "hetzner-dev is of the dev kind: a version is a usage error" 2
new_checkout; green_ci; green_build 1.1.0
release --env hetzner-prod 1.1.0
check "a real hetzner-prod release deploys there" "deploy --env hetzner-prod --from-registry 1.1.0" "$(cat "$FAKE_LOG")"
check "and smoke-tests there" "smoke --env hetzner-prod --expect-tag 1.1.0" "$(cat "$FAKE_LOG")"
absent "never with the dev env" "deploy --env dev" "$(cat "$FAKE_LOG")"

finish release.test.sh || exit 1
echo "RELEASE_TESTS_OK"
