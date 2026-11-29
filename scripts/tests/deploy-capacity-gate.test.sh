#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Borek Data Ventures UG
# =============================================================================
# deploy-capacity-gate.test.sh — WP-47: deploy.sh runs the capacity gate on the values it
# applies (live release values + chart defaults + VALUES_OVERLAY) and stops before the backup and
# `helm upgrade` when they do not fit the node.
# =============================================================================
#   bash scripts/tests/deploy-capacity-gate.test.sh
#
# Runs the REAL deploy.sh, the REAL check-capacity.mjs and the REAL `helm template` of this chart
# inside a throwaway tree. Only the cluster side is faked: kubectl is a stub that logs; helm is a
# wrapper that answers `get values` from a fixture (the "live release"), `get manifest` with
# nothing, logs `upgrade` WITHOUT running it, and passes everything else (template) to the real
# helm. deploy/pre-upgrade-backup.sh is a stub that logs. The registry probe is a stub, so no
# Docker is needed (`--from-registry`). Needs helm, the subchart .tgz files and os-ui's js-yaml.
set -uo pipefail
cd "$(dirname "$0")/../.." || exit 2
REPO=$PWD
. scripts/tests/assert.sh
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
REAL_HELM=$(command -v helm) || { echo "helm not on PATH"; exit 2; }
[ -d os-ui/node_modules/js-yaml ] || { echo "js-yaml missing (npm --prefix os-ui ci)"; exit 2; }
ls charts/sovereign-agentic-os/charts/*.tgz >/dev/null 2>&1 || { echo "no subchart .tgz (helm dependency build charts/sovereign-agentic-os)"; exit 2; }

# ---- the throwaway operator tree ------------------------------------------------------------
T=$TMP/tree
mkdir -p "$T/scripts/lib" "$T/scripts/gateway" "$T/deploy" "$T/os-ui" "$T/charts"
cp scripts/deploy.sh scripts/check-capacity.mjs "$T/scripts/"
cp deploy/gateway-no-config-models.yaml "$T/deploy/"   # deploy.sh layers it on every deploy
mkdir -p "$T/deploy/envs/hetzner-prod"
cp deploy/envs/hetzner-prod/values.hetzner-ax102.yaml "$T/deploy/envs/hetzner-prod/"   # layered on every hetzner-prod deploy
cp scripts/lib/*.py scripts/lib/*.sh "$T/scripts/lib/"
cp -R charts/sovereign-agentic-os "$T/charts/"
cp os-ui/package.json "$T/os-ui/"
ln -s "$REPO/os-ui/node_modules" "$T/os-ui/node_modules"
cat > "$T/deploy/pre-upgrade-backup.sh" <<'STUB'
#!/usr/bin/env bash
echo "backup $*" >> "$FAKE_LOG"
STUB
chmod +x "$T/deploy/pre-upgrade-backup.sh"

BIN=$TMP/bin; mkdir -p "$BIN"
cat > "$BIN/kubectl" <<'STUB'
#!/usr/bin/env bash
echo "kubectl $*" >> "$FAKE_LOG"
# The rotation drift guard lists the Secrets: none is managed by rotate-secrets.sh here.
# apiserver-cidrs.py reads the pods: none carries an injected KUBERNETES_SERVICE_HOST here.
case "$*" in *"get secrets -o json"*|*"get pods -o json"*) echo '{"items":[]}' ;; esac
# The Hetzner target: the env marker, the node's instance-type label and Velero's BSL phase.
case "$*" in *"get configmap sovereign-os-environment"*) printf '%s' "${FAKE_MARKER:-}" ;; esac
case "$*" in *"get nodes"*) printf '%s' "${FAKE_FLAVOUR:-}" ;; esac
case "$*" in *"backupstoragelocations"*) printf '%s' "${FAKE_BSL:-}" ;; esac
# --first-install asks Helm's release Secrets directly: FAKE_HELM_SECRETS lists them, FAKE_HELM_SECRET_ERR fails the read.
case "$*" in *"get secret -l owner=helm"*)
  [ -z "${FAKE_HELM_SECRET_ERR:-}" ] || { echo 'Error from server (Forbidden): secrets is forbidden' >&2; exit 1; }
  printf '%s' "${FAKE_HELM_SECRETS:-}" ;;
esac
# The gateway preflight execs scripts/gateway/gateway_live.py in the gateway pod: answer with a fixture.
case "$*" in *" exec deploy/agentic-os-litellm "*) [ -n "${FAKE_GATEWAY_JSON:-}" ] && cat "$FAKE_GATEWAY_JSON" ;; esac
# FAKE_LITELLM_GET=notfound|forbidden: how `get deploy agentic-os-litellm` fails (first install vs no access).
case "$*" in *"get deploy agentic-os-litellm"*)
  case ${FAKE_LITELLM_GET:-} in
    notfound)  echo 'Error from server (NotFound): deployments.apps "agentic-os-litellm" not found' >&2; exit 1 ;;
    forbidden) echo 'Error from server (Forbidden): deployments.apps "agentic-os-litellm" is forbidden' >&2; exit 1 ;;
  esac ;;
esac
exit 0
STUB
cat > "$BIN/helm" <<STUB
#!/usr/bin/env bash
[ "\$1" = version ] && { echo v4.2.2; exit 0; }   # helm-version-guard.sh
case "\$*" in
  *" get values "*)   echo "helm get values" >> "\$FAKE_LOG"; cat "\$FAKE_LIVE_VALUES" ;;
  *" get manifest "*) echo "helm get manifest" >> "\$FAKE_LOG" ;;
  *" history "*)      echo "\${FAKE_HISTORY:-[]}" ;;
  *" upgrade "*)      echo "helm upgrade \$*" >> "\$FAKE_LOG" ;;
  *)                  exec "$REAL_HELM" "\$@" ;;
esac
STUB
cat > "$BIN/probe" <<'STUB'
#!/usr/bin/env bash
echo sha256:2222222222222222222222222222222222222222222222222222222222222222
STUB
chmod +x "$BIN"/*

# deploy <live-values-fixture> [overlay] — sets out, rc; the log is in $FAKE_LOG.
deploy() {
  export FAKE_LOG=$TMP/calls.log FAKE_LIVE_VALUES=$1
  : > "$FAKE_LOG"
  local work; work=$(mktemp -d "$TMP/work.XXXX")
  out=$(cd "$T" && PATH="$BIN:$PATH" DEPLOY_REGISTRY_PROBE="$BIN/probe" IMAGE_REPO=registry.example.invalid/sovereign-os \
        VALUES_OVERLAY=${2:-} WORK="$work" GATEWAY_PREFLIGHT=${GW_PREFLIGHT-skip} bash scripts/deploy.sh --from-registry 9.9.9-test 2>&1); rc=$?
  log=$(cat "$FAKE_LOG")
}
FIX=$REPO/scripts/tests/fixtures
printf 'osUI:\n  image:\n    repository: registry.example.invalid/sovereign-os/os-ui\n' > "$TMP/live-defaults.yaml"
# A release with its own secrets (the secret preflight passes); the values are test-only strings.
{ cat "$TMP/live-defaults.yaml"
  printf 'litellmMasterKey: sk-test-%s\nagentRuntime:\n  token: rt-test-%s\n' "$(printf 'a%.0s' {1..32})" "$(printf 'b%.0s' {1..32})"
  printf 'langfuseInit:\n  publicKey: pk-lf-test-%s\n  secretKey: sk-lf-test-%s\n  userPassword: lf-admin-test-%s\n' "$(printf 'c%.0s' {1..16})" "$(printf 'd%.0s' {1..16})" "$(printf 'e%.0s' {1..16})"
} > "$TMP/live-ok.yaml"
# The live release itself over-commits: the gate must read the RELEASE values, not chart defaults.
{ cat "$TMP/live-ok.yaml"; cat "$FIX/capacity-overcommit-cpu.yaml"; } > "$TMP/live-overcommit.yaml"

echo "== release values that fit"
deploy "$TMP/live-ok.yaml"
check "the gate runs on the release values" "check-capacity: ok" "$out"
check "the deploy goes on to the backup" "backup" "$log"
check "and to helm upgrade" "helm upgrade" "$log"

echo "== a release still on the public development secrets (secret preflight)"
deploy "$TMP/live-defaults.yaml"
rc_is "deploy exits 1" 1
check "it says the secret preflight stopped it" "SECRET_PREFLIGHT_FAILED" "$out"
check "it names the variable" "LITELLM_MASTER_KEY" "$out"
check "it points at the rotation procedure" "docs/ops/secret-rotation.md" "$out"
absent "it prints no secret value" "sk-litellm-local-dev-master" "$out"
absent "no backup is taken" "backup" "$log"
absent "no helm upgrade runs" "helm upgrade" "$log"

echo "== live release values that over-commit"
deploy "$TMP/live-overcommit.yaml"
rc_is "deploy exits 1" 1
check "it says the gate stopped it" "CAPACITY_GATE_FAILED" "$out"
check "with the gate's reason" "CPU requests" "$out"
absent "no backup is taken" "backup" "$log"
absent "no helm upgrade runs" "helm upgrade" "$log"

echo "== a VALUES_OVERLAY that over-commits"
deploy "$TMP/live-ok.yaml" "$FIX/capacity-overcommit-memory-limits.yaml"
rc_is "deploy exits 1" 1
check "the overlay is gated too" "memory limits" "$out"
absent "no helm upgrade runs" "helm upgrade" "$log"


echo "== the gateway preflight (no config models after this deploy)"
cp deploy/gateway-no-config-models.yaml "$T/deploy/" 2>/dev/null || true
cp scripts/gateway/*.mjs scripts/gateway/*.py "$T/scripts/gateway/" 2>/dev/null
printf '{"missing":[{"name":"sovereign-default","referenced_by":["config file","key agent-x"]}],"config_models":["sovereign-default"],"db_models":[],"aliases":3}\n' > "$TMP/gw-missing.json"
printf '{"missing":[],"config_models":["sovereign-default"],"db_models":["sovereign-default"],"aliases":3}\n' > "$TMP/gw-ok.json"
GW_PREFLIGHT='' FAKE_GATEWAY_JSON="$TMP/gw-missing.json" deploy "$TMP/live-ok.yaml"
rc_is "a referenced model without a database row stops the deploy" 1
check "it says the gateway preflight stopped it" "GATEWAY_PREFLIGHT_FAILED" "$out"
check "it names the model and who references it" "sovereign-default  (referenced by: config file; key agent-x)" "$out"
absent "before the backup" "backup" "$log"
absent "and before helm upgrade" "helm upgrade" "$log"
GW_PREFLIGHT='' FAKE_GATEWAY_JSON="$TMP/gw-missing.json" ALLOW_GATEWAY_MODELS_MISSING=1 deploy "$TMP/live-ok.yaml"
check "ALLOW_GATEWAY_MODELS_MISSING=1 goes ahead, loudly" "DEPLOYING ANYWAY" "$out"
check "and reaches helm upgrade" "helm upgrade" "$log"
GW_PREFLIGHT='' FAKE_GATEWAY_JSON="$TMP/gw-ok.json" deploy "$TMP/live-ok.yaml"
check "every referenced model in the database: the deploy goes on" "helm upgrade" "$log"
GW_PREFLIGHT='' FAKE_GATEWAY_JSON='' deploy "$TMP/live-ok.yaml"
rc_is "an unreadable gateway stops the deploy too" 1
check "and says the gateway could not be read" "GATEWAY_PREFLIGHT_UNREADABLE" "$out"
GW_PREFLIGHT='' FAKE_LITELLM_GET=notfound deploy "$TMP/live-ok.yaml"
check "no gateway yet (NotFound) is a first install: the deploy goes on" "first install" "$out"
check "and reaches helm upgrade" "helm upgrade" "$log"
GW_PREFLIGHT='' FAKE_LITELLM_GET=forbidden deploy "$TMP/live-ok.yaml"
rc_is "any other kubectl error stops the deploy (fail closed)" 1
check "and names it" "GATEWAY_PREFLIGHT_UNREADABLE — kubectl get deploy agentic-os-litellm failed: Error from server (Forbidden)" "$out"
absent "before helm upgrade" "helm upgrade" "$log"

echo "== the Hetzner target: hetzner-prod (kind prod) on the AX102 budget"
# deploy_hz <live-values> <args…> — deploy.sh --env hetzner-prod against the faked k3s node.
deploy_hz() {
  export FAKE_LOG=$TMP/calls.log FAKE_LIVE_VALUES=$1; shift
  : > "$FAKE_LOG"
  local work; work=$(mktemp -d "$TMP/work.XXXX")
  out=$(cd "$T" && PATH="$BIN:$PATH" DEPLOY_REGISTRY_PROBE="$BIN/probe" IMAGE_REPO=registry.example.invalid/sovereign-os \
        WORK="$work" GATEWAY_PREFLIGHT=skip FAKE_MARKER=${FAKE_MARKER-hetzner-prod} FAKE_FLAVOUR=${FAKE_FLAVOUR-ax102} \
        bash scripts/deploy.sh --env hetzner-prod --from-registry 9.9.9-test "$@" 2>&1); rc=$?
  log=$(cat "$FAKE_LOG")
}
FAKE_HISTORY='[{"revision": 7}]' deploy_hz "$TMP/live-ok.yaml"
check "a hetzner-prod deploy with a release reaches helm upgrade" "helm upgrade" "$log"
check "the guard accepts the marked node" "ENV_GUARD_OK env=hetzner-prod context=hzagenticos" "$out"
check "the values come from the live release" "helm get values" "$log"
check "the AX102 profile is layered" "layering deploy/envs/hetzner-prod/values.hetzner-ax102.yaml" "$out"
check "the gate checks the node's flavour" "dev node flavour ax102 matches" "$out"
check "the AX102 budget is used" "31000m CPU" "$out"
check "the backup gate runs (kind prod)" "backup" "$log"
check "the upgrade carries the AX102 profile" "values.hetzner-ax102.yaml" "$log"
absent "no --install on an existing release" "--install" "$log"
FAKE_HISTORY='[{"revision": 7}]' FAKE_FLAVOUR=ccx33 deploy_hz "$TMP/live-ok.yaml"
rc_is "NEGATIVE TWIN: hetzner-prod on a node that is not an AX102 exits 1" 1
check "named" "DEV_NODE_MISMATCH" "$out"
absent "before the backup" "backup" "$log"
FAKE_HISTORY='[{"revision": 7}]' FAKE_MARKER='' deploy_hz "$TMP/live-ok.yaml"
rc_is "NEGATIVE TWIN: an unmarked node is never hetzner-prod" 1
check "refused by the guard" "DEPLOY_REFUSED" "$out"
absent "no helm call" "helm " "$log"
FAKE_HISTORY='[{"revision": 7}]' FAKE_MARKER=dev deploy_hz "$TMP/live-ok.yaml"
rc_is "NEGATIVE TWIN: a node marked dev is never hetzner-prod" 1

echo "== hetzner-prod --first-install: once, from the exported base values, Velero ready"
cp "$TMP/live-ok.yaml" "$TMP/base.yaml"
FAKE_BSL=Available HETZNER_PROD_BASE_VALUES=$TMP/base.yaml deploy_hz "$TMP/live-ok.yaml" --first-install
check "the first install reaches helm upgrade" "helm upgrade" "$log"
check "it derives from the base values" "first install: deriving the values from $TMP/base.yaml" "$out"
absent "not from a live release" "helm get values" "$log"
check "it requires Velero instead of a backup" "velero/default: Available" "$out"
absent "no backup is attempted (nothing exists yet)" "backup " "$log"
check "helm installs" "upgrade --install --create-namespace" "$log"
FAKE_BSL=Unavailable HETZNER_PROD_BASE_VALUES=$TMP/base.yaml deploy_hz "$TMP/live-ok.yaml" --first-install
rc_is "NEGATIVE TWIN: Velero not Available stops the first install" 1
check "named" "VELERO_NOT_READY" "$out"
absent "no helm upgrade" "helm upgrade" "$log"
FAKE_HISTORY='[{"revision": 7}]' FAKE_BSL=Available HETZNER_PROD_BASE_VALUES=$TMP/base.yaml deploy_hz "$TMP/live-ok.yaml" --first-install
rc_is "NEGATIVE TWIN: --first-install on a node that has a release exits 1" 1
check "named" "FIRST_INSTALL_REFUSED" "$out"
FAKE_BSL=Available HETZNER_PROD_BASE_VALUES=$TMP/nonexistent.yaml deploy_hz "$TMP/live-ok.yaml" --first-install
rc_is "NEGATIVE TWIN: no base values file exits 1" 1
check "named" "HETZNER_PROD_BASE_VALUES_MISSING" "$out"
out=$(cd "$T" && PATH="$BIN:$PATH" DEPLOY_REGISTRY_PROBE="$BIN/probe" bash scripts/deploy.sh --env prod --first-install --from-registry 9.9.9-test 2>&1); rc=$?
rc_is "NEGATIVE TWIN: --first-install is refused for STACKIT prod" 2

FAKE_HELM_SECRETS=secret/sh.helm.release.v1.agentic-os.v3 FAKE_BSL=Available HETZNER_PROD_BASE_VALUES=$TMP/base.yaml deploy_hz "$TMP/live-ok.yaml" --first-install
rc_is "NEGATIVE TWIN: Helm release Secrets without readable history still refuse --first-install" 1
check "named" "FIRST_INSTALL_REFUSED" "$out"
absent "no helm upgrade" "helm upgrade" "$log"
FAKE_HELM_SECRET_ERR=1 FAKE_BSL=Available HETZNER_PROD_BASE_VALUES=$TMP/base.yaml deploy_hz "$TMP/live-ok.yaml" --first-install
rc_is "NEGATIVE TWIN: an unreadable release list is a refusal, never 'no release'" 1
check "named" "cannot tell whether agentic-os exists" "$out"
absent "no helm upgrade" "helm upgrade" "$log"

echo "== off-cluster writers: hetzner-prod never writes into STACKIT's storage"
# STACKIT production's own backup targets (deploy/overlays/opensearch-s3-snapshots.stackit.yaml style).
{ cat "$TMP/live-ok.yaml"
  printf 'opensearchSnapshots:\n  enabled: true\n  s3:\n    enabled: true\n    bucket: prod-os\n    endpointHost: object.storage.eu01.onstackit.cloud\n'
  printf 'backup:\n  gitBundles:\n    enabled: true\n    bucket: prod-git\n'
} > "$TMP/base-stackit-backups.yaml"
FAKE_BSL=Available HETZNER_PROD_BASE_VALUES=$TMP/base-stackit-backups.yaml deploy_hz "$TMP/live-ok.yaml" --first-install
check "STACKIT's snapshot + git-bundle targets are switched off by the AX102 profile: the install goes on" "OFFSITE_WRITERS_OK" "$out"
check "and reaches helm upgrade" "helm upgrade" "$log"
{ cat "$TMP/live-ok.yaml"; printf 'langfuse:\n  s3:\n    endpoint: https://object.storage.eu01.onstackit.cloud\n'; } > "$TMP/base-stackit-langfuse.yaml"
FAKE_BSL=Available HETZNER_PROD_BASE_VALUES=$TMP/base-stackit-langfuse.yaml deploy_hz "$TMP/live-ok.yaml" --first-install
rc_is "NEGATIVE TWIN: a writer still pointed at STACKIT stops the first install" 1
check "it names the key and the host" "langfuse.s3.endpoint = object.storage.eu01.onstackit.cloud" "$out"
absent "before any helm upgrade" "helm upgrade" "$log"
absent "and before the capacity gate" "capacity gate" "$out"
printf 'langfuse:\n  s3:\n    endpoint: https://nbg1.your-objectstorage.com\n' > "$TMP/hz-langfuse.yaml"
FAKE_BSL=Available HETZNER_PROD_BASE_VALUES=$TMP/base-stackit-langfuse.yaml VALUES_OVERLAY=$TMP/hz-langfuse.yaml deploy_hz "$TMP/live-ok.yaml" --first-install
check "the twin: the same writer pointed at Hetzner Object Storage passes" "OFFSITE_WRITERS_OK" "$out"
{ cat "$TMP/live-ok.yaml"; printf 'opensearch:\n  config:\n    opensearch.yml: |\n      path.repo: ["/usr/share/opensearch/snapshots"]\n      s3.client.default.endpoint: object.storage.eu01.onstackit.cloud\n'; } > "$TMP/live-os-client.yaml"
FAKE_HISTORY='[{"revision": 7}]' deploy_hz "$TMP/live-os-client.yaml"
rc_is "NEGATIVE TWIN: every hetzner-prod deploy (not only the first) refuses OpenSearch's S3 client on STACKIT" 1
check "named" "opensearch.config.opensearch.yml s3.client.*.endpoint = object.storage.eu01.onstackit.cloud" "$out"
absent "no backup, no upgrade" "backup" "$log"
{ cat "$TMP/live-ok.yaml"; printf 'postgres:\n  enabled: false\n  external:\n    host: pg.flex.eu01.onstackit.cloud\n'; } > "$TMP/live-managed-pg.yaml"
FAKE_HISTORY='[{"revision": 7}]' deploy_hz "$TMP/live-managed-pg.yaml"
rc_is "NEGATIVE TWIN: a managed Postgres shared with STACKIT is refused" 1
check "named" "postgres.external.host = pg.flex.eu01.onstackit.cloud" "$out"
deploy "$TMP/live-os-client.yaml"
absent "STACKIT production is not subject to the Hetzner writer guard" "off-cluster writers" "$out"

echo "== STACKIT production is unchanged by the Hetzner target"
deploy "$TMP/live-ok.yaml"
absent "no AX102 profile on STACKIT prod" "values.hetzner-ax102.yaml" "$out$log"
absent "no flavour check on STACKIT prod" "dev node flavour" "$out"
check "the STACKIT budget (capacity.yaml) is used" "7910m CPU" "$out"

finish deploy-capacity-gate.test
