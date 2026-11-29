#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Borek Data Ventures UG
# shellcheck disable=SC2029 # ssh command strings expand here ON PURPOSE: constants and %q-quoted args only, never a secret
# =============================================================================
# k3s-node.sh — turn a fresh Ubuntu 24.04 LTS server into a hardened single-node k3s cluster that
# scripts/deploy.sh can deploy the Sovereign Agentic OS to.
# =============================================================================
#   scripts/bootstrap/k3s-node.sh --env hetzner-prod --platform dedicated --ssh root@<ip> \
#       --ssh-allow <cidr>[,<cidr>] --server-location fsn1 \
#       --velero-bucket <bucket> --velero-location nbg1 --velero-credentials-file <file> \
#       [--dry-run] [--yes]
#   scripts/bootstrap/k3s-node.sh --env hetzner-prod --ssh root@<ip> --fetch-kubeconfig
#   scripts/bootstrap/k3s-node.sh ... --local        (run ON the node, as root; --ssh ships this)
#
# Reusable for any single server the OS is installed on (Hetzner dedicated and Cloud today; a
# customer's server or an appliance box later): its only input is SSH access to a fresh Ubuntu
# 24.04 and an environment name. docs/ops/install-hetzner.md is the step-by-step guide.
#
# PHASES, in this order (--phases picks a subset; the default is all of them):
#   preflight  read-only: root, Ubuntu 24.04, amd64; the environment marker (a node marked for ANOTHER
#              env is refused before anything changes); on --platform dedicated a healthy software
#              RAID 1 (/proc/mdstat: every md array raid1 with all members up, / on an md device).
#   packages   unattended-upgrades for SECURITY updates only (no automatic reboot: a single node
#              reboots in a planned window), chrony against Hetzner's NTP servers (time sync).
#   ssh        key-only SSH (no passwords, no keyboard-interactive, root by key only); refused when
#              root has no authorized key (it would lock the operator out); `sshd -t` before reload.
#   firewall   ufw: deny incoming; 22/tcp ONLY from --ssh-allow; 80 and 443 from anywhere; the pod
#              and service networks (10.42/16, 10.43/16) to the host and forwarded; 6443 explicitly
#              denied (the API server is reached through an SSH tunnel, never from the internet).
#   k3s        the pinned binary (version + sha256, scripts/dev/platform-versions.env), its own
#              systemd unit, /etc/rancher/k3s/config.yaml: bundled traefik and servicelb off,
#              secrets encryption at rest on, kubelet max-pods 250 + reservations, Pod Security
#              admission defaults (baseline enforced, restricted warned/audited; kube-system,
#              ingress-nginx and velero exempt — the chart labels its own namespaces explicitly),
#              protect-kernel-defaults with the sysctls it needs, vm.max_map_count for OpenSearch.
#              On --platform cloud: cloud-provider=external (the Hetzner CCM initialises the node);
#              on dedicated: the node label node.kubernetes.io/instance-type=<flavour> that
#              deploy.sh's capacity gate checks.
#   marker     the ConfigMap kube-public/sovereign-os-environment (environment=<env>) that
#              scripts/lib/env-guard.sh requires — written right after k3s is up, before any add-on,
#              so the cluster is never unmarked while anything runs on it.
#   addons     Helm (pinned) on the node, then each chart pulled at its pinned version, its sha256
#              checked, installed from the verified file: Hetzner CCM (cloud only), Hetzner CSI
#              (cloud + --storage hcloud-volumes only; otherwise k3s local-path stays the default
#              StorageClass), ingress-nginx (ingress-nginx-values.yaml + .hetzner.yaml), cert-manager
#              + ClusterIssuer letsencrypt-prod, Velero (deploy/velero/values.yaml) against Hetzner
#              Object Storage in a DIFFERENT location than the server, and the agentic-os namespace
#              with its Pod Security labels. kube-state-metrics is rendered by the chart itself.
#
# GUARANTEES
#   - Idempotent: every file is written only when its content differs, k3s restarts only when its
#     binary, unit or config changed, Helm releases are `upgrade --install`. A second run reports
#     `unchanged` for every file.
#   - --dry-run prints every step and every file it would write (path, mode, size) and changes
#     nothing; with --ssh it makes NO connection at all.
#   - No silent fallback: a missing input, a checksum mismatch, a RAID that is not healthy, a backup
#     location equal to the server's, a marker of another env — each stops the run with a named
#     reason (`BOOTSTRAP_REFUSED: …`) and the exit code 1.
#   - Secrets only from files the operator provides (the Hetzner API token, the Object Storage key).
#     Their content never appears on a command line, in a log line or in the plan; --ssh copies
#     them over stdin into a mode-600 directory on the node and deletes them when the run ends.
#   - Nothing here talks to the Hetzner API. The CCM and CSI driver on the node do, with the token.
#
# Env (tests only): BOOTSTRAP_ROOT=<dir> prefixes every host path and skips the root check;
# BOOTSTRAP_WAIT_SECONDS bounds each wait (default 300); BOOTSTRAP_SLEEP (default 5);
# BOOTSTRAP_VERSIONS_FILE replaces the pins file (to prove a checksum mismatch is refused).
# Internal: BOOTSTRAP_PLAN_ONLY=1 marks the operator-side plan of `--ssh … --dry-run` (there is no node to read).
#
# THE ENVIRONMENT CHECK IS NOT A PHASE. Before any phase, whatever --phases selects (dry runs included), the
# node's env label in /etc/rancher/k3s/config.yaml and its marker ConfigMap must be absent or this env; an
# installed k3s whose env can be read from neither is refused (MARKER_UNREADABLE).
set -euo pipefail

SELF_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# In --ssh mode the bundle is laid out on the node exactly like the repository, so the same paths work.
REPO_ROOT=$(cd "$SELF_DIR/../.." && pwd)
R=${BOOTSTRAP_ROOT:-}
WAIT=${BOOTSTRAP_WAIT_SECONDS:-300}
SLEEP=${BOOTSTRAP_SLEEP:-5}
REMOTE_DIR=/root/sovereign-os-bootstrap

ENV_NAME='' PLATFORM='' SSH_TARGET='' LOCAL='' DRY_RUN='' YES='' FETCH_KUBECONFIG=''
SSH_ALLOW='' SERVER_LOCATION='' FLAVOUR='' STORAGE=local-path INGRESS_MODE=hostport
HCLOUD_TOKEN_FILE='' HCLOUD_NETWORK='' VELERO_BUCKET='' VELERO_LOCATION='' VELERO_CREDS_FILE=''
VELERO_SC_MAP='' ACME_EMAIL=${ACME_EMAIL:-contact@datamasterclass.com} SKIP_RAID_CHECK=''
PHASES='preflight packages ssh firewall k3s marker addons' TUNNEL_PORT='' KUBECONFIG_OUT=''
SSH_KEY='' I_KNOW_SSH_ALLOW=''

usage() { sed -n '9,14p' "$0" | sed 's/^# \{0,1\}//'; echo "  full reference: the header of $0 and docs/ops/install-hetzner.md"; }
refuse() { echo "BOOTSTRAP_REFUSED: $*" >&2; exit 1; }
say()  { printf '\n==> %s\n' "$*"; }
note() { printf '   %s\n' "$*"; }

while [ $# -gt 0 ]; do
  case $1 in
    --env)                     ENV_NAME=${2:-}; shift ;;
    --platform)                PLATFORM=${2:-}; shift ;;
    --ssh)                     SSH_TARGET=${2:-}; shift ;;
    --local)                   LOCAL=1 ;;
    --dry-run)                 DRY_RUN=1 ;;
    --yes)                     YES=1 ;;
    --phases)                  PHASES=$(printf '%s' "${2:-}" | tr ',' ' '); shift ;;
    --ssh-allow)               SSH_ALLOW=$(printf '%s' "${2:-}" | tr ',' ' '); shift ;;
    --server-location)         SERVER_LOCATION=${2:-}; shift ;;
    --node-flavour)            FLAVOUR=${2:-}; shift ;;
    --storage)                 STORAGE=${2:-}; shift ;;
    --ingress-mode)            INGRESS_MODE=${2:-}; shift ;;
    --hcloud-token-file)       HCLOUD_TOKEN_FILE=${2:-}; shift ;;
    --hcloud-network)          HCLOUD_NETWORK=${2:-}; shift ;;
    --velero-bucket)           VELERO_BUCKET=${2:-}; shift ;;
    --velero-location)         VELERO_LOCATION=${2:-}; shift ;;
    --velero-credentials-file) VELERO_CREDS_FILE=${2:-}; shift ;;
    --velero-storage-class-map) VELERO_SC_MAP=${2:-}; shift ;;
    --acme-email)              ACME_EMAIL=${2:-}; shift ;;
    --skip-raid-check)         SKIP_RAID_CHECK=1 ;;
    --fetch-kubeconfig)        FETCH_KUBECONFIG=1 ;;
    --ssh-key)                 SSH_KEY=${2:-}; shift ;;
    --i-know-ssh-allow)        I_KNOW_SSH_ALLOW=1 ;;
    --tunnel-port)             TUNNEL_PORT=${2:-}; shift ;;
    --kubeconfig-out)          KUBECONFIG_OUT=${2:-}; shift ;;
    -h|--help)                 usage; exit 0 ;;
    *) echo "k3s-node.sh: unknown argument $1" >&2; usage >&2; exit 2 ;;
  esac
  shift
done

# --- inputs ---------------------------------------------------------------------------------
case $ENV_NAME in
  hetzner-prod) KCTX=$(bash "$REPO_ROOT/scripts/lib/env-guard.sh" --env hetzner-prod --print-default-context); PORT_DEFAULT=16443 ;;
  hetzner-dev)  KCTX=$(bash "$REPO_ROOT/scripts/lib/env-guard.sh" --env hetzner-dev --print-default-context); PORT_DEFAULT=26443 ;;
  *) refuse "--env must be hetzner-prod or hetzner-dev (got '${ENV_NAME}'); scripts/lib/env-guard.sh knows no other k3s env" ;;
esac
TUNNEL_PORT=${TUNNEL_PORT:-$PORT_DEFAULT}
[ -n "$SSH_TARGET" ] || [ -n "$LOCAL" ] || refuse "give --ssh <user@host> (from your machine) or --local (on the node)"
[ -z "$SSH_TARGET" ] || [ -z "$LOCAL" ] || refuse "--ssh and --local exclude each other"
SSH_OPTS=(-o BatchMode=yes -o StrictHostKeyChecking=yes -o ConnectTimeout=20)
# --ssh-key: offer exactly this key. sshd allows 3 attempts (MaxAuthTries, ssh phase); an agent that offers
# several keys first can use them up ("Too many authentication failures") — IdentitiesOnly stops that.
if [ -n "$SSH_KEY" ]; then
  [ -r "$SSH_KEY" ] || refuse "--ssh-key '$SSH_KEY' is not readable"
  SSH_OPTS+=(-i "$SSH_KEY" -o IdentitiesOnly=yes)
fi

# judge_markers <where> <k3s installed: yes|no> <config label> <api: ok|down> <api marker>
# The node's environment, from TWO sources: the label k3s-node.sh writes into /etc/rancher/k3s/config.yaml
# (readable with the API server down) and the marker ConfigMap. Any source naming another env refuses; an
# installed k3s whose env can be read from neither source refuses too — an unreadable API is never "no marker".
judge_markers() {
  local where=$1 present=$2 cfg=$3 api=$4 m=$5
  [ -z "$cfg" ] || [ "$cfg" = "$ENV_NAME" ] || refuse "WRONG_ENV_MARKER: $where is labelled sovereign-os/environment=$cfg in /etc/rancher/k3s/config.yaml, not $ENV_NAME — refusing to touch it"
  [ -z "$m" ] || [ "$m" = "$ENV_NAME" ] || refuse "WRONG_ENV_MARKER: $where is marked environment=$m, not $ENV_NAME — refusing to touch it"
  if [ "$present" = yes ] && [ -z "$cfg" ] && { [ "$api" != ok ] || [ -z "$m" ]; }; then
    refuse "MARKER_UNREADABLE: $where runs k3s, but its environment can be read neither from /etc/rancher/k3s/config.yaml nor from the API (api: $api) — refusing to touch it. If it is a half-finished bootstrap of THIS env, remove /usr/local/bin/k3s and run again."
  fi
  return 0
}
# The label k3s-node.sh writes; prints the env or nothing.
cfg_label() { sed -n 's/^ *- "sovereign-os\/environment=\([a-z0-9-]*\)"$/\1/p' "$1" 2>/dev/null | head -1 || true; }

# --fetch-kubeconfig: the operator's kubeconfig for this node, through the SSH tunnel. Read-only on
# the node; the file is written with mode 600 and never printed.
if [ -n "$FETCH_KUBECONFIG" ]; then
  [ -n "$SSH_TARGET" ] || refuse "--fetch-kubeconfig needs --ssh"
  OUT=${KUBECONFIG_OUT:-$HOME/.kube/$KCTX.yaml}
  [ -z "$DRY_RUN" ] || { echo "[dry-run] would read /etc/rancher/k3s/k3s.yaml over ssh and write $OUT (mode 600): context $KCTX, server https://127.0.0.1:$TUNNEL_PORT"; exit 0; }
  ( umask 077; mkdir -p "$(dirname "$OUT")"
    ssh "${SSH_OPTS[@]}" "$SSH_TARGET" 'cat /etc/rancher/k3s/k3s.yaml' \
      | python3 -c '
import sys, yaml
ctx, port, out = sys.argv[1], sys.argv[2], sys.argv[3]
k = yaml.safe_load(sys.stdin)
k["clusters"][0]["name"] = ctx; k["clusters"][0]["cluster"]["server"] = f"https://127.0.0.1:{port}"
k["users"][0]["name"] = ctx
k["contexts"] = [{"name": ctx, "context": {"cluster": ctx, "user": ctx}}]
k["current-context"] = ctx
yaml.safe_dump(k, open(out, "w"), sort_keys=False)
' "$KCTX" "$TUNNEL_PORT" "$OUT" ) || refuse "could not read the k3s kubeconfig from $SSH_TARGET"
  chmod 600 "$OUT"
  echo "KUBECONFIG_OK $OUT context=$KCTX"
  echo "   open the tunnel first (6443 is never public):  ssh -N -L 127.0.0.1:$TUNNEL_PORT:127.0.0.1:6443 $SSH_TARGET"
  echo "   then:  export KUBECONFIG=$OUT   # this shell only"
  exit 0
fi

case $PLATFORM in
  dedicated) FLAVOUR=${FLAVOUR:-ax102} ;;
  cloud)     FLAVOUR=${FLAVOUR:-ccx33} ;;
  *) refuse "--platform must be dedicated (a Hetzner dedicated server, e.g. the AX102) or cloud (Hetzner Cloud, e.g. the CCX33)" ;;
esac
case $FLAVOUR in *[!a-z0-9.-]*|'') refuse "--node-flavour '$FLAVOUR' is not a flavour name" ;; esac
case $STORAGE in
  local-path) ;;
  hcloud-volumes) [ "$PLATFORM" = cloud ] || refuse "--storage hcloud-volumes needs --platform cloud (a dedicated server has no Hetzner Cloud volumes)" ;;
  *) refuse "--storage must be local-path or hcloud-volumes" ;;
esac
case $INGRESS_MODE in
  hostport) ;;
  loadbalancer) [ "$PLATFORM" = cloud ] || refuse "--ingress-mode loadbalancer needs --platform cloud (the Hetzner CCM creates the load balancer)" ;;
  *) refuse "--ingress-mode must be hostport or loadbalancer" ;;
esac
has_phase() { case " $PHASES " in *" $1 "*) return 0 ;; *) return 1 ;; esac; }
for p in $PHASES; do
  case $p in preflight|packages|ssh|firewall|k3s|marker|addons) ;; *) refuse "unknown phase '$p'" ;; esac
done
if has_phase firewall || has_phase ssh; then
  [ -n "$SSH_ALLOW" ] || refuse "--ssh-allow <cidr>[,<cidr>] is required: port 22 is open ONLY to these source ranges"
  for c in $SSH_ALLOW; do
    case $c in
      0.0.0.0/0|::/0) refuse "--ssh-allow $c would open SSH to the whole internet" ;;
      */*) ;;
      *) refuse "--ssh-allow '$c' is not a CIDR (write 203.0.113.7/32)" ;;
    esac
  done
fi
if has_phase addons; then
  [ -n "$SERVER_LOCATION" ] || refuse "--server-location is required (the Hetzner location of THIS server, e.g. fsn1)"
  [ -n "$VELERO_BUCKET" ] || refuse "--velero-bucket is required (the Hetzner Object Storage bucket for backups)"
  [ -n "$VELERO_LOCATION" ] || refuse "--velero-location is required (the Object Storage location: fsn1, nbg1 or hel1)"
  case $VELERO_LOCATION in fsn1|nbg1|hel1) ;; *) refuse "--velero-location must be fsn1, nbg1 or hel1 (Hetzner Object Storage locations)" ;; esac
  [ "$VELERO_LOCATION" != "$SERVER_LOCATION" ] \
    || refuse "BACKUP_SAME_LOCATION: the backup bucket ($VELERO_LOCATION) must be in a DIFFERENT location than the server ($SERVER_LOCATION)"
  [ -s "$VELERO_CREDS_FILE" ] || refuse "--velero-credentials-file '$VELERO_CREDS_FILE' is missing or empty (an AWS-style credentials file with the Object Storage key)"
  if ! grep -q '^aws_access_key_id *=' "$VELERO_CREDS_FILE" || ! grep -q '^aws_secret_access_key *=' "$VELERO_CREDS_FILE"; then
    refuse "--velero-credentials-file has no [default] aws_access_key_id / aws_secret_access_key lines (content not shown)"
  fi
  if [ "$PLATFORM" = cloud ]; then
    [ -s "$HCLOUD_TOKEN_FILE" ] || refuse "--hcloud-token-file is required on --platform cloud (the Hetzner cloud controller manager needs the API token)"
  fi
fi

# --- the --ssh mode: ship this script and its inputs, then run it ON the node ----------------
if [ -n "$SSH_TARGET" ]; then
  BUNDLE=(scripts/bootstrap/k3s-node.sh scripts/lib/env-guard.sh scripts/dev/platform-versions.env
          scripts/dev/ingress-nginx-values.yaml scripts/dev/ingress-nginx-values.hetzner.yaml
          scripts/dev/ingress-nginx-values.hetzner-lb.yaml deploy/velero/values.yaml)
  ARGS=(--local --env "$ENV_NAME" --platform "$PLATFORM" --phases "$(printf '%s' "$PHASES" | tr ' ' ',')"
        --node-flavour "$FLAVOUR" --storage "$STORAGE" --ingress-mode "$INGRESS_MODE" --acme-email "$ACME_EMAIL")
  [ -z "$SSH_ALLOW" ]       || ARGS+=(--ssh-allow "$(printf '%s' "$SSH_ALLOW" | tr ' ' ',')")
  [ -z "$SERVER_LOCATION" ] || ARGS+=(--server-location "$SERVER_LOCATION")
  [ -z "$VELERO_BUCKET" ]   || ARGS+=(--velero-bucket "$VELERO_BUCKET" --velero-location "$VELERO_LOCATION" --velero-credentials-file "$REMOTE_DIR/secrets/velero-credentials")
  [ -z "$VELERO_SC_MAP" ]   || ARGS+=(--velero-storage-class-map "$VELERO_SC_MAP")
  [ -z "$HCLOUD_TOKEN_FILE" ] || ARGS+=(--hcloud-token-file "$REMOTE_DIR/secrets/hcloud-token")
  [ -z "$HCLOUD_NETWORK" ]  || ARGS+=(--hcloud-network "$HCLOUD_NETWORK")
  [ -z "$SKIP_RAID_CHECK" ] || ARGS+=(--skip-raid-check)
  [ -z "$DRY_RUN" ]         || ARGS+=(--dry-run)
  [ -z "$YES" ]             || ARGS+=(--yes)
  if [ -n "$DRY_RUN" ]; then
    say "dry-run: NO connection to $SSH_TARGET. The run would:"
    note "1. read-only probe on $SSH_TARGET: Ubuntu release, and the marker kube-public/sovereign-os-environment if k3s exists (refused when it is not '$ENV_NAME')"
    note "2. copy ${#BUNDLE[@]} files to $SSH_TARGET:$REMOTE_DIR (tar over ssh): ${BUNDLE[*]}"
    [ -z "$VELERO_CREDS_FILE" ] || note "3. copy the Velero credentials file over stdin to $REMOTE_DIR/secrets/velero-credentials (mode 600; content never shown)"
    [ -z "$HCLOUD_TOKEN_FILE" ] || note "3. copy the Hetzner API token file over stdin to $REMOTE_DIR/secrets/hcloud-token (mode 600; content never shown)"
    note "4. run on the node: bash $REMOTE_DIR/scripts/bootstrap/k3s-node.sh ${ARGS[*]}"
    note "5. delete $REMOTE_DIR/secrets on the node"
    say "the node-side plan (the same script, --dry-run, here):"
    LOCAL_ARGS=("${ARGS[@]}")
    # The plan runs here against no host: preflight probes are skipped in a dry run.
    for i in "${!LOCAL_ARGS[@]}"; do
      case ${LOCAL_ARGS[$i]} in
        "$REMOTE_DIR/secrets/velero-credentials") LOCAL_ARGS[i]=$VELERO_CREDS_FILE ;;
        "$REMOTE_DIR/secrets/hcloud-token")       LOCAL_ARGS[i]=$HCLOUD_TOKEN_FILE ;;
      esac
    done
    BOOTSTRAP_PLAN_ONLY=1 BOOTSTRAP_ROOT=${BOOTSTRAP_ROOT:-} bash "$0" "${LOCAL_ARGS[@]}"
    exit $?
  fi
  [ -n "$YES" ] || refuse "this changes $SSH_TARGET (firewall, SSH, k3s): run --dry-run first, then add --yes"
  say "probe $SSH_TARGET (read-only)"
  probe=$(ssh "${SSH_OPTS[@]}" "$SSH_TARGET" \
    '. /etc/os-release; echo "os=$ID-$VERSION_ID"; echo "client=${SSH_CONNECTION%% *}"
     echo "cfg=$(sed -n "s/^ *- \"sovereign-os\/environment=\([a-z0-9-]*\)\"$/\1/p" /etc/rancher/k3s/config.yaml 2>/dev/null | head -1)"
     if [ -x /usr/local/bin/k3s ]; then echo k3s=yes
       if /usr/local/bin/k3s kubectl get --raw /readyz >/dev/null 2>&1; then echo api=ok
         echo "marker=$(/usr/local/bin/k3s kubectl -n kube-public get configmap sovereign-os-environment -o jsonpath={.data.environment} 2>/dev/null || true)"
       else echo api=down; echo marker=; fi
     else echo k3s=no; echo api=down; echo marker=; fi') \
    || refuse "cannot reach $SSH_TARGET over SSH (host key in known_hosts? key-based root login? docs/ops/install-hetzner.md P3)"
  note "$(printf '%s' "$probe" | tr '\n' ' ')"
  case $probe in *os=ubuntu-24.04*) ;; *) refuse "$SSH_TARGET is not Ubuntu 24.04" ;; esac
  pv() { printf '%s\n' "$probe" | sed -n "s/^$1=//p" | head -1; }
  judge_markers "$SSH_TARGET" "$(pv k3s)" "$(pv cfg)" "$(pv api)" "$(pv marker)"
  # The operator must stay inside the SSH allowlist, or the firewall phase locks them out.
  client=$(pv client)
  if has_phase firewall && [ -z "$I_KNOW_SSH_ALLOW" ]; then
    [ -n "$client" ] || refuse "SSH_ALLOW_UNVERIFIED: the node did not report your source address (SSH_CONNECTION); pass --i-know-ssh-allow if you are sure --ssh-allow covers it"
    # shellcheck disable=SC2086 # $SSH_ALLOW is a word list of CIDRs by design
    python3 -c 'import ipaddress, sys
ip = ipaddress.ip_address(sys.argv[1])
sys.exit(0 if any(ip in ipaddress.ip_network(c, strict=False) for c in sys.argv[2:] if ipaddress.ip_network(c, strict=False).version == ip.version) else 1)' \
      "$client" $SSH_ALLOW \
      || refuse "SSH_ALLOW_LOCKOUT: you reach $SSH_TARGET from $client, which is not inside --ssh-allow ($SSH_ALLOW); the firewall would lock you out. Add it, or pass --i-know-ssh-allow (e.g. you come through a jump host that is listed)"
    note "your source $client is inside --ssh-allow"
  fi
  say "ship the bootstrap to $SSH_TARGET:$REMOTE_DIR"
  ssh "${SSH_OPTS[@]}" "$SSH_TARGET" "rm -rf $REMOTE_DIR && mkdir -m 700 -p $REMOTE_DIR/secrets"
  tar -C "$REPO_ROOT" -cf - "${BUNDLE[@]}" | ssh "${SSH_OPTS[@]}" "$SSH_TARGET" "tar -C $REMOTE_DIR -xf -"
  # shellcheck disable=SC2329 # invoked by the EXIT trap
  cleanup_remote() { ssh "${SSH_OPTS[@]}" "$SSH_TARGET" "rm -rf $REMOTE_DIR/secrets" || echo "WARNING: could not delete $REMOTE_DIR/secrets on $SSH_TARGET — delete it by hand" >&2; }
  trap cleanup_remote EXIT
  [ -z "$VELERO_CREDS_FILE" ] || ssh "${SSH_OPTS[@]}" "$SSH_TARGET" "umask 077; cat > $REMOTE_DIR/secrets/velero-credentials" < "$VELERO_CREDS_FILE"
  [ -z "$HCLOUD_TOKEN_FILE" ] || ssh "${SSH_OPTS[@]}" "$SSH_TARGET" "umask 077; cat > $REMOTE_DIR/secrets/hcloud-token" < "$HCLOUD_TOKEN_FILE"
  say "run on the node"
  q=$(printf ' %q' "${ARGS[@]}")
  ssh "${SSH_OPTS[@]}" "$SSH_TARGET" "bash $REMOTE_DIR/scripts/bootstrap/k3s-node.sh$q"
  exit $?
fi

# =============================================================================================
# --local: ON the node.
# =============================================================================================
# shellcheck source=scripts/dev/platform-versions.env
. "${BOOTSTRAP_VERSIONS_FILE:-$REPO_ROOT/scripts/dev/platform-versions.env}"
for v in K3S_VERSION K3S_SHA256_AMD64 HELM_VERSION HELM_SHA256_AMD64 INGRESS_NGINX_CHART_VERSION INGRESS_NGINX_CHART_SHA256 \
         CERT_MANAGER_CHART_VERSION CERT_MANAGER_CHART_SHA256 VELERO_CHART_VERSION VELERO_CHART_SHA256 \
         HCLOUD_CCM_CHART_VERSION HCLOUD_CCM_CHART_SHA256 HCLOUD_CSI_CHART_VERSION HCLOUD_CSI_CHART_SHA256; do
  [ -n "${!v:-}" ] || refuse "scripts/dev/platform-versions.env has no $v"
done
[ -n "$DRY_RUN" ] || [ -n "$YES" ] || refuse "this changes the node: run --dry-run first, then add --yes"
[ -n "$DRY_RUN" ] || [ -n "$R" ] || [ "$(id -u)" = 0 ] || refuse "run as root on the node (or use --ssh from your machine)"
CHANGED=0
KUBECTL=(k3s kubectl --kubeconfig "$R/etc/rancher/k3s/k3s.yaml")
export KUBECONFIG="$R/etc/rancher/k3s/k3s.yaml"

# x <command…> — run a command, or print it in a dry run. Never given a secret value.
x() {
  if [ -n "$DRY_RUN" ]; then echo "   [dry-run] $*"; else "$@"; fi
}
# put <path> <mode> — write stdin to <path> when it differs; prints changed/unchanged.
put() {
  local path=$R$1 mode=$2 tmp
  tmp=$(mktemp)
  cat > "$tmp"
  if [ -n "$DRY_RUN" ]; then
    echo "   [dry-run] write $1 (mode $mode, $(wc -c < "$tmp" | tr -d ' ') bytes)"
    rm -f "$tmp"; return 0
  fi
  if [ -f "$path" ] && cmp -s "$tmp" "$path"; then
    note "unchanged $1"; rm -f "$tmp"; return 0
  fi
  mkdir -p "$(dirname "$path")"
  install -m "$mode" "$tmp" "$path"
  rm -f "$tmp"
  note "wrote     $1"
  CHANGED=1
  return 0
}
wait_for() { # wait_for <what> <command…>
  local what=$1 t=0; shift
  if [ -n "$DRY_RUN" ]; then echo "   [dry-run] wait (up to ${WAIT}s) until $what"; return 0; fi
  until "$@" >/dev/null 2>&1; do
    t=$((t + SLEEP)); [ "$t" -le "$WAIT" ] || refuse "timed out after ${WAIT}s waiting until $what"
    sleep "$SLEEP"
  done
  note "ok: $what"
}
k3s_present() { [ -x "$R/usr/local/bin/k3s" ]; }
marker_now() { "${KUBECTL[@]}" -n kube-public get configmap sovereign-os-environment -o jsonpath='{.data.environment}' 2>/dev/null || true; }

say "bootstrap env=$ENV_NAME platform=$PLATFORM flavour=$FLAVOUR storage=$STORAGE ingress=$INGRESS_MODE${DRY_RUN:+ (DRY RUN: nothing is changed)}"
note "phases: $PHASES"

# --- the environment of this node: ALWAYS, whatever --phases says, dry run included ------------
# Read-only. Every phase changes the node, so none may run on a node of another env. The one exception
# is the operator-side plan of `--ssh … --dry-run`, which runs on the OPERATOR's machine (no node to read).
if [ -n "${BOOTSTRAP_PLAN_ONLY:-}" ]; then
  echo "   [dry-run] check on the node: its env label in /etc/rancher/k3s/config.yaml and its marker are absent or '$ENV_NAME' (another env, or k3s with neither readable, is refused)"
else
  cfg=$(cfg_label "$R/etc/rancher/k3s/config.yaml")
  if k3s_present; then
    if "${KUBECTL[@]}" get --raw /readyz >/dev/null 2>&1; then api=ok; m=$(marker_now); else api=down; m=''; fi
    judge_markers "this node" yes "$cfg" "$api" "$m"
    note "environment: existing k3s (label '${cfg:-none}', API $api, marker '${m:-none}'): this env"
  else
    judge_markers "this node" no "$cfg" down ''
    note "environment: no k3s yet, label '${cfg:-none}': this env"
  fi
fi

# --- preflight -------------------------------------------------------------------------------
if has_phase preflight; then
  say "preflight (read-only)"
  if [ -n "$DRY_RUN" ]; then
    echo "   [dry-run] check: Ubuntu 24.04 on x86_64, run as root"
    [ "$PLATFORM" != dedicated ] || [ -n "$SKIP_RAID_CHECK" ] || echo "   [dry-run] check: /proc/mdstat — every md array is raid1 with all members up, and / is on md"
  else
    ID='' VERSION_ID=''
    # shellcheck disable=SC1091 # the node's own file
    . "$R/etc/os-release"
    [ "$ID-$VERSION_ID" = ubuntu-24.04 ] || refuse "this node runs ${ID:-?} ${VERSION_ID:-?}, not Ubuntu 24.04 LTS"
    [ "$(uname -m)" = x86_64 ] || refuse "the pins are linux/amd64; this node is $(uname -m)"
    note "Ubuntu 24.04, x86_64"
    if [ -r "$R/proc/swaps" ] && [ "$(wc -l < "$R/proc/swaps")" -gt 1 ]; then
      echo "   !!! swap is ON: the kubelet's memory accounting assumes none — install without a swap partition (docs/ops/install-hetzner.md P2)" >&2
    fi
    if [ "$PLATFORM" = dedicated ]; then
      if [ -n "$SKIP_RAID_CHECK" ]; then
        echo "   !!! --skip-raid-check: the software RAID 1 is NOT verified (only for a server with hardware RAID; docs/ops/install-hetzner.md)" >&2
      else
        md="$R/proc/mdstat"
        [ -r "$md" ] || refuse "RAID_NOT_FOUND: no /proc/mdstat — install with Hetzner installimage SWRAID 1 / SWRAIDLEVEL 1 (docs/ops/install-hetzner.md P2)"
        arrays=$(grep -E '^md[0-9]+ *:' "$md" || true)
        [ -n "$arrays" ] || refuse "RAID_NOT_FOUND: /proc/mdstat lists no md array (installimage SWRAID 1 / SWRAIDLEVEL 1)"
        bad=$(printf '%s\n' "$arrays" | grep -v ' raid1 ' || true)
        [ -z "$bad" ] || refuse "RAID_NOT_RAID1: not raid1: $(printf '%s' "$bad" | cut -d' ' -f1 | paste -sd, -)"
        degraded=$(grep -E '\[[0-9]+/[0-9]+\] \[[U_]+\]' "$md" | grep '_' || true)
        [ -z "$degraded" ] || refuse "RAID_DEGRADED: an md array has a missing member ($(printf '%s' "$degraded" | tr -s ' ' | head -1)) — replace the disk first"
        root_src=$(findmnt -n -o SOURCE / 2>/dev/null || true)
        case $root_src in /dev/md*) ;; *) refuse "RAID_ROOT_NOT_ON_MD: / is on '${root_src:-?}', not on an md device" ;; esac
        note "software RAID 1 healthy: $(printf '%s' "$arrays" | cut -d' ' -f1 | paste -sd, -); / on $root_src"
      fi
    fi
  fi
fi

# --- packages: security updates, time ---------------------------------------------------------
if has_phase packages; then
  say "packages: unattended security upgrades, chrony"
  x env DEBIAN_FRONTEND=noninteractive apt-get update -q
  x env DEBIAN_FRONTEND=noninteractive apt-get install -y -q unattended-upgrades chrony ufw
  put /etc/apt/apt.conf.d/20auto-upgrades 0644 <<'EOF'
// Written by scripts/bootstrap/k3s-node.sh: refresh lists and run unattended-upgrades daily.
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
APT::Periodic::AutocleanInterval "7";
EOF
  put /etc/apt/apt.conf.d/52sovereign-os-unattended 0644 <<'EOF'
// Written by scripts/bootstrap/k3s-node.sh. SECURITY updates only; no automatic reboot — a
// single-node cluster reboots in a planned window (docs/ops/install-hetzner.md "Patching").
Unattended-Upgrade::Allowed-Origins {
        "${distro_id}:${distro_codename}-security";
        "${distro_id}ESMApps:${distro_codename}-apps-security";
        "${distro_id}ESM:${distro_codename}-infra-security";
};
Unattended-Upgrade::Automatic-Reboot "false";
Unattended-Upgrade::Remove-Unused-Dependencies "true";
EOF
  put /etc/chrony/sources.d/sovereign-os-hetzner.sources 0644 <<'EOF'
# Written by scripts/bootstrap/k3s-node.sh: Hetzner's own NTP servers (reachable from every Hetzner location).
server ntp1.hetzner.de iburst
server ntp2.hetzner.com iburst
server ntp3.hetzner.net iburst
EOF
  x systemctl enable --now unattended-upgrades.service chrony.service
  x systemctl restart chrony.service
fi

# --- ssh: key only ---------------------------------------------------------------------------
if has_phase ssh; then
  say "ssh: key-only login"
  if [ -z "$DRY_RUN" ]; then
    [ -s "$R/root/.ssh/authorized_keys" ] || refuse "NO_AUTHORIZED_KEY: /root/.ssh/authorized_keys is empty — key-only SSH would lock you out"
    note "root has $(grep -cE '^(ssh-|ecdsa-|sk-)' "$R/root/.ssh/authorized_keys" || true) authorized key(s)"
  fi
  CHANGED=0
  put /etc/ssh/sshd_config.d/10-sovereign-os.conf 0644 <<'EOF'
# Written by scripts/bootstrap/k3s-node.sh: key-only SSH. Port 22 is open only to the operator's
# source ranges (ufw); this file makes sure a password can never be tried from there either.
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitRootLogin prohibit-password
PubkeyAuthentication yes
PermitEmptyPasswords no
X11Forwarding no
AllowAgentForwarding no
MaxAuthTries 3
LoginGraceTime 30
EOF
  if [ "$CHANGED" = 1 ] || [ -n "$DRY_RUN" ]; then
    x sshd -t
    # Ubuntu 24.04 starts sshd through ssh.socket: reload a running daemon, else the next
    # connection's sshd reads the new file anyway.
    x systemctl try-reload-or-restart ssh.service
  fi
fi

# --- firewall --------------------------------------------------------------------------------
if has_phase firewall; then
  say "firewall (ufw): 22 from $SSH_ALLOW only; 80, 443 public; 6443 closed"
  RULES=()
  for c in $SSH_ALLOW; do RULES+=("allow from $c to any port 22 proto tcp comment sovereign-os-ssh"); done
  RULES+=("allow 80/tcp comment sovereign-os-http" "allow 443/tcp comment sovereign-os-https"
          "allow from 10.42.0.0/16 comment sovereign-os-pods-to-host" "allow from 10.43.0.0/16 comment sovereign-os-services-to-host"
          "route allow from 10.42.0.0/16 comment sovereign-os-pods-forward" "route allow to 10.42.0.0/16 comment sovereign-os-to-pods"
          "deny 6443/tcp comment sovereign-os-apiserver-never-public")
  want=$(printf '%s\n' "${RULES[@]}")
  have=$(cat "$R/etc/sovereign-os/ufw-rules.applied" 2>/dev/null || true)
  active=''
  if [ -z "$DRY_RUN" ]; then
    case $(ufw status 2>/dev/null || true) in *'Status: active'*) active=1 ;; esac
  fi
  if [ -z "$DRY_RUN" ] && [ "$want" = "$have" ] && [ -n "$active" ]; then
    note "unchanged: ufw active with the same ${#RULES[@]} rules"
  else
    # A reset drops stale rules (an SSH range taken off the list). ufw keeps established
    # connections, so the SSH session running this survives the reload.
    x ufw --force reset
    x ufw default deny incoming
    x ufw default allow outgoing
    x ufw default deny routed
    for r in "${RULES[@]}"; do
      # shellcheck disable=SC2086 # each rule is a word list by design
      x ufw $r
    done
    x ufw --force enable
    printf '%s\n' "$want" | put /etc/sovereign-os/ufw-rules.applied 0600
  fi
fi

# --- k3s ---------------------------------------------------------------------------------------
if has_phase k3s; then
  say "k3s $K3S_VERSION (sha256-pinned)"
  CHANGED=0
  put /etc/sysctl.d/90-sovereign-os.conf 0644 <<'EOF'
# Written by scripts/bootstrap/k3s-node.sh.
# OpenSearch's documented requirement; set on the host, so no privileged init container runs in agentic-os.
vm.max_map_count = 262144
# The values kubelet's protect-kernel-defaults expects (it refuses to start when they differ).
vm.panic_on_oom = 0
vm.overcommit_memory = 1
kernel.panic = 10
kernel.panic_on_oops = 1
# Many pods on one node watch files (Dagster, os-ui, ingress-nginx).
fs.inotify.max_user_instances = 8192
fs.inotify.max_user_watches = 524288
EOF
  put /etc/modules-load.d/sovereign-os-k3s.conf 0644 <<'EOF'
overlay
br_netfilter
EOF
  if [ "$CHANGED" = 1 ] || [ -n "$DRY_RUN" ]; then
    x modprobe overlay
    x modprobe br_netfilter
    x sysctl --system
  fi

  BIN=$R/usr/local/bin/k3s
  K3S_RESTART=0
  have_sha=$( [ -f "$BIN" ] && sha256sum "$BIN" | cut -d' ' -f1 || true)
  if [ -n "$DRY_RUN" ]; then
    echo "   [dry-run] download https://github.com/k3s-io/k3s/releases/download/${K3S_VERSION//+/%2B}/k3s, refuse unless sha256 = $K3S_SHA256_AMD64, install to /usr/local/bin/k3s"
  elif [ "$have_sha" = "$K3S_SHA256_AMD64" ]; then
    note "unchanged /usr/local/bin/k3s ($K3S_VERSION, sha256 verified)"
  else
    tmp=$(mktemp)
    curl -fsSL --retry 3 -o "$tmp" "https://github.com/k3s-io/k3s/releases/download/${K3S_VERSION//+/%2B}/k3s"
    got=$(sha256sum "$tmp" | cut -d' ' -f1)
    [ "$got" = "$K3S_SHA256_AMD64" ] || { rm -f "$tmp"; refuse "K3S_CHECKSUM_MISMATCH: the downloaded k3s $K3S_VERSION has sha256 $got, the pin is $K3S_SHA256_AMD64"; }
    mkdir -p "$(dirname "$BIN")"
    install -m 0755 "$tmp" "$BIN"; rm -f "$tmp"
    note "installed /usr/local/bin/k3s $K3S_VERSION (sha256 verified)"
    K3S_RESTART=1
  fi
  for l in kubectl crictl ctr; do
    [ -n "$DRY_RUN" ] || [ -e "$R/usr/local/bin/$l" ] || ln -s k3s "$R/usr/local/bin/$l"
  done

  CHANGED=0
  if [ "$PLATFORM" = cloud ]; then
    # The Hetzner CCM (add-ons) initialises the node and sets its instance-type label (ccx33).
    PROVIDER_CFG='disable-cloud-controller: true'
    KUBELET_PROVIDER='  - "cloud-provider=external"'
    TYPE_LABEL=''
  else
    PROVIDER_CFG=''
    KUBELET_PROVIDER=''
    # The instance-type label is normally set by a cloud controller; a dedicated server has none, so
    # kubelet sets it (it may label itself with node.kubernetes.io/instance-type). deploy.sh's
    # capacity gate compares it with the budget's flavour.
    TYPE_LABEL='  - "node.kubernetes.io/instance-type='"$FLAVOUR"'"'
  fi
  NODEPORT_ADDRESSES=127.0.0.1/32
  [ "$INGRESS_MODE" != loadbalancer ] || NODEPORT_ADDRESSES=127.0.0.1/32,10.0.0.0/8
  put /etc/rancher/k3s/config.yaml 0600 <<EOF
# Written by scripts/bootstrap/k3s-node.sh ($ENV_NAME, $PLATFORM). Reference: https://docs.k3s.io/cli/server
write-kubeconfig-mode: "0600"
# The chart brings ingress-nginx (installed by the bootstrap) and needs no service load balancer.
disable:
  - traefik
  - servicelb
# Secrets encrypted at rest (aescbc key in /var/lib/rancher/k3s/server/cred/encryption-config.json).
secrets-encryption: true
# 6443 is never public (ufw); the operator reaches it through an SSH tunnel to 127.0.0.1.
tls-san:
  - "127.0.0.1"
protect-kernel-defaults: true
kube-apiserver-arg:
  - "admission-control-config-file=/etc/rancher/k3s/pod-security.yaml"
kubelet-arg:
  - "max-pods=250"
  - "kube-reserved=cpu=500m,memory=1Gi"
  - "system-reserved=cpu=500m,memory=1Gi"
  - "eviction-hard=memory.available<500Mi,nodefs.available<10%,imagefs.available<10%"
$KUBELET_PROVIDER
# NodePorts listen on loopback only. kube-proxy DNATs a NodePort to a pod BEFORE ufw's INPUT chain sees it
# (forwarded traffic, allowed by the route rule to the pod network), so ufw alone would NOT close them.
# Host ports (ingress 80/443) are CNI portmap rules and are not affected. With a Hetzner Load Balancer
# (--ingress-mode loadbalancer) the LB reaches the NodePorts over the private network (10.0.0.0/8) only.
kube-proxy-arg:
  - "nodeport-addresses=$NODEPORT_ADDRESSES"
node-label:
  - "sovereign-os/environment=$ENV_NAME"
$TYPE_LABEL
$PROVIDER_CFG
EOF
  # Pod Security admission defaults (https://kubernetes.io/docs/tasks/configure-pod-container/enforce-standards-admission-controller/).
  # An unlabelled namespace gets baseline enforced; the chart labels the namespaces it wants
  # restricted itself (apps, scanner, kube-state-metrics, ...), and the bootstrap labels agentic-os.
  # Exempt: kube-system (k3s's own), ingress-nginx (host ports) and velero (node-agent hostPath).
  put /etc/rancher/k3s/pod-security.yaml 0600 <<'EOF'
apiVersion: apiserver.config.k8s.io/v1
kind: AdmissionConfiguration
plugins:
  - name: PodSecurity
    configuration:
      apiVersion: pod-security.admission.config.k8s.io/v1
      kind: PodSecurityConfiguration
      defaults:
        enforce: "baseline"
        enforce-version: "latest"
        audit: "restricted"
        audit-version: "latest"
        warn: "restricted"
        warn-version: "latest"
      exemptions:
        usernames: []
        runtimeClasses: []
        namespaces: [kube-system, ingress-nginx, velero]
EOF
  put /etc/systemd/system/k3s.service 0644 <<'EOF'
# Written by scripts/bootstrap/k3s-node.sh — the upstream unit of k3s's installer, without the
# installer (the binary is pinned and checksum-verified instead of `curl | sh`).
[Unit]
Description=Lightweight Kubernetes (k3s)
Documentation=https://k3s.io
Wants=network-online.target
After=network-online.target

[Service]
Type=notify
EnvironmentFile=-/etc/default/k3s
KillMode=process
Delegate=yes
LimitNOFILE=1048576
LimitNPROC=infinity
LimitCORE=infinity
TasksMax=infinity
TimeoutStartSec=0
Restart=always
RestartSec=5s
ExecStartPre=-/sbin/modprobe br_netfilter
ExecStartPre=-/sbin/modprobe overlay
ExecStart=/usr/local/bin/k3s server

[Install]
WantedBy=multi-user.target
EOF
  [ "$CHANGED" = 0 ] || K3S_RESTART=1
  if [ -n "$DRY_RUN" ]; then
    echo "   [dry-run] systemctl daemon-reload; systemctl enable k3s; (re)start k3s when the binary, unit or config changed"
  elif [ "$K3S_RESTART" = 1 ] || ! systemctl is-active --quiet k3s.service; then
    systemctl daemon-reload
    systemctl enable k3s.service
    systemctl restart k3s.service
    note "k3s (re)started"
  else
    note "k3s unchanged and active: not restarted"
  fi
  wait_for "the API server answers" "${KUBECTL[@]}" get --raw /readyz
  wait_for "the node is Ready" "${KUBECTL[@]}" wait --for=condition=Ready node --all --timeout=10s
  if [ -z "$DRY_RUN" ]; then
    # Read into a variable first: `… | grep -q` under pipefail fails when grep closes the pipe early.
    # Retried for the seconds right after a (re)start in which the status endpoint is not up yet.
    enc='' t=0
    until case $enc in *'Encryption Status: Enabled'*) true ;; *) false ;; esac; do
      [ "$t" -le "$WAIT" ] || refuse "SECRETS_ENCRYPTION_OFF: k3s secrets-encrypt status says: $(printf '%s' "$enc" | head -3 | tr '\n' ' ')"
      enc=$(k3s secrets-encrypt status 2>&1 || true)
      case $enc in *'Encryption Status: Enabled'*) break ;; esac
      t=$((t + SLEEP)); sleep "$SLEEP"
    done
    note "ok: secrets encryption at rest enabled"
    pods=$("${KUBECTL[@]}" get nodes -o jsonpath='{.items[0].status.allocatable.pods}')
    [ "$pods" = 250 ] || refuse "MAX_PODS: the node allows $pods pods, not 250"
    note "ok: max-pods 250"
    if "${KUBECTL[@]}" -n kube-system get deploy traefik >/dev/null 2>&1; then refuse "TRAEFIK_PRESENT: the bundled traefik runs although it is disabled"; fi
    note "ok: no bundled traefik, no servicelb"
  fi
fi

# --- marker ------------------------------------------------------------------------------------
if has_phase marker; then
  say "environment marker kube-public/sovereign-os-environment = $ENV_NAME"
  if [ -n "$DRY_RUN" ]; then
    echo "   [dry-run] refuse if the marker exists with another value; else apply ConfigMap kube-public/sovereign-os-environment environment=$ENV_NAME provider=hetzner platform=$PLATFORM"
  else
    m=$(marker_now)
    [ -z "$m" ] || [ "$m" = "$ENV_NAME" ] || refuse "WRONG_ENV_MARKER: this node is marked environment=$m, not $ENV_NAME"
    "${KUBECTL[@]}" apply -f - >/dev/null <<EOF
apiVersion: v1
kind: ConfigMap
metadata:
  name: sovereign-os-environment
  namespace: kube-public
  labels: { app.kubernetes.io/part-of: sovereign-agentic-os }
data:
  environment: $ENV_NAME
  provider: hetzner
  platform: $PLATFORM
EOF
    [ "$(marker_now)" = "$ENV_NAME" ] || refuse "the marker could not be written"
    note "ok: environment=$ENV_NAME"
  fi
fi

# --- addons ------------------------------------------------------------------------------------
# chart <file var> <name> <repo> <version> <sha256> — pull a chart, verify its sha256, print its path.
chart() {
  local name=$1 repo=$2 version=$3 sha=$4 dir got
  dir=$(mktemp -d)
  helm pull "$name" --repo "$repo" --version "$version" -d "$dir" >/dev/null \
    || refuse "could not pull chart $name $version from $repo"
  set -- "$dir"/*.tgz
  [ -f "$1" ] || refuse "helm pull left no chart file for $name $version"
  got=$(sha256sum "$1" | cut -d' ' -f1)
  [ "$got" = "$sha" ] || refuse "CHART_CHECKSUM_MISMATCH: $name $version has sha256 $got, the pin is $sha"
  echo "$1"
}
# install <release> <namespace> <name> <repo> <version> <sha256> [helm args…]
install_chart() {
  local rel=$1 ns=$2 name=$3 repo=$4 version=$5 sha=$6; shift 6
  if [ -n "$DRY_RUN" ]; then
    echo "   [dry-run] helm pull $name $version from $repo, refuse unless sha256 = $sha"
    echo "   [dry-run] helm upgrade --install $rel <verified $name-$version.tgz> -n $ns --create-namespace --wait $*"
    return 0
  fi
  local tgz; tgz=$(chart "$name" "$repo" "$version" "$sha")
  helm upgrade --install "$rel" "$tgz" -n "$ns" --create-namespace --wait --timeout 10m "$@" >/dev/null
  note "ok: $rel ($name $version, sha256 verified)"
}

if has_phase addons; then
  say "add-ons"
  # Helm 4 on the node, pinned like k3s.
  HB=$R/usr/local/bin/helm
  if [ -n "$DRY_RUN" ]; then
    echo "   [dry-run] download https://get.helm.sh/helm-$HELM_VERSION-linux-amd64.tar.gz, refuse unless sha256 = $HELM_SHA256_AMD64, install to /usr/local/bin/helm"
  elif [ -x "$HB" ] && [ "$("$HB" version --template '{{.Version}}' 2>/dev/null || true)" = "$HELM_VERSION" ]; then
    note "unchanged /usr/local/bin/helm $HELM_VERSION"
  else
    tdir=$(mktemp -d)
    curl -fsSL --retry 3 -o "$tdir/helm.tgz" "https://get.helm.sh/helm-$HELM_VERSION-linux-amd64.tar.gz"
    got=$(sha256sum "$tdir/helm.tgz" | cut -d' ' -f1)
    [ "$got" = "$HELM_SHA256_AMD64" ] || refuse "HELM_CHECKSUM_MISMATCH: helm $HELM_VERSION has sha256 $got, the pin is $HELM_SHA256_AMD64"
    tar -C "$tdir" -xzf "$tdir/helm.tgz" linux-amd64/helm
    mkdir -p "$(dirname "$HB")"; install -m 0755 "$tdir/linux-amd64/helm" "$HB"; rm -rf "$tdir"
    note "installed /usr/local/bin/helm $HELM_VERSION (sha256 verified)"
  fi

  if [ "$PLATFORM" = cloud ]; then
    say "Hetzner cloud controller manager (Cloud only)"
    if [ -n "$DRY_RUN" ]; then
      echo "   [dry-run] apply Secret kube-system/hcloud: key token from --hcloud-token-file (content never shown)${HCLOUD_NETWORK:+, key network=$HCLOUD_NETWORK}"
    else
      NET_ARG=()
      [ -z "$HCLOUD_NETWORK" ] || NET_ARG=(--from-literal=network="$HCLOUD_NETWORK")
      "${KUBECTL[@]}" -n kube-system create secret generic hcloud --from-file=token="$HCLOUD_TOKEN_FILE" ${NET_ARG[@]+"${NET_ARG[@]}"} \
        --dry-run=client -o yaml | "${KUBECTL[@]}" apply -f - >/dev/null
      note "ok: Secret kube-system/hcloud (token from file)"
    fi
    install_chart hcloud-ccm kube-system hcloud-cloud-controller-manager https://charts.hetzner.cloud \
      "$HCLOUD_CCM_CHART_VERSION" "$HCLOUD_CCM_CHART_SHA256"
    wait_for "the CCM initialised the node (instance type $FLAVOUR)" \
      sh -c "[ \"\$(${KUBECTL[*]} get nodes -o jsonpath='{.items[0].metadata.labels.node\.kubernetes\.io/instance-type}')\" = '$FLAVOUR' ]"
    if [ "$STORAGE" = hcloud-volumes ]; then
      say "Hetzner CSI driver: hcloud-volumes becomes the default StorageClass"
      install_chart hcloud-csi kube-system hcloud-csi https://charts.hetzner.cloud \
        "$HCLOUD_CSI_CHART_VERSION" "$HCLOUD_CSI_CHART_SHA256"
      x "${KUBECTL[@]}" annotate storageclass local-path storageclass.kubernetes.io/is-default-class=false --overwrite
    fi
  fi
  if [ "$STORAGE" = local-path ] && [ -z "$DRY_RUN" ]; then
    d=$("${KUBECTL[@]}" get storageclass local-path -o jsonpath='{.metadata.annotations.storageclass\.kubernetes\.io/is-default-class}' 2>/dev/null || true)
    [ "$d" = true ] || refuse "STORAGE_DEFAULT: k3s's local-path is not the default StorageClass (found '${d:-none}')"
    note "ok: default StorageClass local-path (/var/lib/rancher/k3s/storage$([ "$PLATFORM" = dedicated ] && echo ', on the RAID 1'))"
  fi

  say "ingress-nginx $INGRESS_NGINX_CHART_VERSION ($INGRESS_MODE)"
  IARGS=(-f "$REPO_ROOT/scripts/dev/ingress-nginx-values.yaml" -f "$REPO_ROOT/scripts/dev/ingress-nginx-values.hetzner.yaml")
  if [ "$INGRESS_MODE" = loadbalancer ]; then
    IARGS+=(-f "$REPO_ROOT/scripts/dev/ingress-nginx-values.hetzner-lb.yaml"
            --set-string "controller.service.annotations.load-balancer\.hetzner\.cloud/location=$SERVER_LOCATION"
            --set-string "controller.service.annotations.load-balancer\.hetzner\.cloud/name=sovereign-os-$ENV_NAME")
  fi
  install_chart ingress-nginx ingress-nginx ingress-nginx https://kubernetes.github.io/ingress-nginx \
    "$INGRESS_NGINX_CHART_VERSION" "$INGRESS_NGINX_CHART_SHA256" "${IARGS[@]}"

  say "cert-manager $CERT_MANAGER_CHART_VERSION + ClusterIssuer letsencrypt-prod"
  install_chart cert-manager cert-manager cert-manager https://charts.jetstack.io \
    "$CERT_MANAGER_CHART_VERSION" "$CERT_MANAGER_CHART_SHA256" \
    --set crds.enabled=true \
    --set resources.requests.cpu=10m --set resources.requests.memory=64Mi --set resources.limits.memory=128Mi \
    --set webhook.resources.requests.cpu=10m --set webhook.resources.requests.memory=64Mi --set webhook.resources.limits.memory=128Mi \
    --set cainjector.resources.requests.cpu=10m --set cainjector.resources.requests.memory=64Mi --set cainjector.resources.limits.memory=128Mi
  if [ -n "$DRY_RUN" ]; then
    echo "   [dry-run] apply ClusterIssuer letsencrypt-prod (ACME HTTP-01 via nginx, email $ACME_EMAIL)"
  else
    "${KUBECTL[@]}" apply -f - >/dev/null <<EOF
apiVersion: cert-manager.io/v1
kind: ClusterIssuer
metadata:
  name: letsencrypt-prod
spec:
  acme:
    server: https://acme-v02.api.letsencrypt.org/directory
    email: $ACME_EMAIL
    privateKeySecretRef: { name: letsencrypt-prod-account }
    solvers:
      - http01: { ingress: { ingressClassName: nginx } }
EOF
    note "ok: ClusterIssuer letsencrypt-prod"
  fi

  S3_URL=https://$VELERO_LOCATION.your-objectstorage.com
  say "Velero $VELERO_CHART_VERSION -> bucket $VELERO_BUCKET at $S3_URL (server in $SERVER_LOCATION)"
  if [ -n "$DRY_RUN" ]; then
    echo "   [dry-run] apply Secret velero/velero-credentials: key cloud from --velero-credentials-file (content never shown)"
  else
    "${KUBECTL[@]}" create namespace velero --dry-run=client -o yaml | "${KUBECTL[@]}" apply -f - >/dev/null
    "${KUBECTL[@]}" -n velero create secret generic velero-credentials --from-file=cloud="$VELERO_CREDS_FILE" \
      --dry-run=client -o yaml | "${KUBECTL[@]}" apply -f - >/dev/null
    note "ok: Secret velero/velero-credentials (from file)"
  fi
  # deploy/velero/values.yaml's 2Gi limits come from production's 80 GiB first backup. Dev holds only
  # synthetic data, so hetzner-dev caps both pods at 1Gi (capacity.hetzner-ccx33.yaml counts that).
  VSIZE=()
  [ "$ENV_NAME" != hetzner-dev ] || VSIZE=(--set resources.limits.memory=1Gi --set nodeAgent.resources.limits.memory=1Gi)
  install_chart velero velero velero https://vmware-tanzu.github.io/helm-charts \
    "$VELERO_CHART_VERSION" "$VELERO_CHART_SHA256" \
    --set upgradeCRDs=false -f "$REPO_ROOT/deploy/velero/values.yaml" ${VSIZE[@]+"${VSIZE[@]}"} \
    --set-string "configuration.backupStorageLocation[0].name=default" \
    --set-string "configuration.backupStorageLocation[0].provider=aws" \
    --set-string "configuration.backupStorageLocation[0].bucket=$VELERO_BUCKET" \
    --set-string "configuration.backupStorageLocation[0].config.region=$VELERO_LOCATION" \
    --set-string "configuration.backupStorageLocation[0].config.s3ForcePathStyle=true" \
    --set-string "configuration.backupStorageLocation[0].config.s3Url=$S3_URL"
  wait_for "Velero's BackupStorageLocation default is Available" \
    sh -c "[ \"\$(${KUBECTL[*]} -n velero get backupstoragelocations.velero.io default -o jsonpath='{.status.phase}')\" = Available ]"
  if [ -n "$VELERO_SC_MAP" ]; then
    # Velero's documented restore remap (https://velero.io/docs/main/restore-reference/#changing-pvpvc-storage-classes):
    # a STACKIT backup's PVCs name SKE's StorageClass, which this cluster does not have.
    MAP_YAML=$(printf '%s' "$VELERO_SC_MAP" | tr ',' '\n' | sed -n 's/^\([a-z0-9.-]*\)=\([a-z0-9.-]*\)$/  \1: \2/p')
    [ -n "$MAP_YAML" ] || refuse "--velero-storage-class-map must be <from>=<to>[,<from>=<to>]"
    if [ -n "$DRY_RUN" ]; then echo "   [dry-run] apply ConfigMap velero/change-storage-class-config: $VELERO_SC_MAP"
    else
      "${KUBECTL[@]}" apply -f - >/dev/null <<EOF
apiVersion: v1
kind: ConfigMap
metadata:
  name: change-storage-class-config
  namespace: velero
  labels:
    velero.io/plugin-config: ""
    velero.io/change-storage-class: RestoreItemAction
data:
$MAP_YAML
EOF
      note "ok: restore storage-class map $VELERO_SC_MAP"
    fi
  fi

  say "namespace agentic-os with its Pod Security labels"
  if [ "$ENV_NAME" = hetzner-dev ]; then
    # = scripts/dev/manifests/namespaces.yaml (STACKIT dev): baseline enforced.
    PSA_ENFORCE=baseline PSA_AUDIT=restricted
  else
    # = STACKIT production, where agentic-os has no Pod Security label (SKE enforces none) and runs
    # the OpenTelemetry pod-log reader (a read-only hostPath). Enforcement is explicit and visible
    # here; baseline is warned and audited, so every pod that would fail it shows up before the
    # namespace is moved to baseline (docs/ops/install-hetzner.md "Pod Security").
    PSA_ENFORCE=privileged PSA_AUDIT=baseline
  fi
  if [ -n "$DRY_RUN" ]; then
    echo "   [dry-run] apply Namespace agentic-os: enforce=$PSA_ENFORCE, warn/audit=$PSA_AUDIT"
  else
    "${KUBECTL[@]}" apply -f - >/dev/null <<EOF
apiVersion: v1
kind: Namespace
metadata:
  name: agentic-os
  labels:
    pod-security.kubernetes.io/enforce: $PSA_ENFORCE
    pod-security.kubernetes.io/enforce-version: latest
    pod-security.kubernetes.io/warn: $PSA_AUDIT
    pod-security.kubernetes.io/audit: $PSA_AUDIT
EOF
    note "ok: agentic-os enforce=$PSA_ENFORCE warn/audit=$PSA_AUDIT"
  fi
fi

if [ -n "$DRY_RUN" ]; then
  echo "BOOTSTRAP_DRY_RUN_OK env=$ENV_NAME platform=$PLATFORM — nothing was changed"
else
  echo "BOOTSTRAP_OK env=$ENV_NAME platform=$PLATFORM flavour=$FLAVOUR"
  echo "   next (from your machine): scripts/bootstrap/k3s-node.sh --env $ENV_NAME --ssh <user@host> --fetch-kubeconfig"
fi
