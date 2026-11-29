#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Borek Data Ventures UG
# shellcheck disable=SC2016 # the stubs below are single-quoted ON PURPOSE: they expand when they run
# =============================================================================
# k3s-node-bootstrap.test.sh — scripts/bootstrap/k3s-node.sh against a FAKE node: no SSH, no root,
# no k3s, no network. Every host path lives under BOOTSTRAP_ROOT, and ssh, apt-get, systemctl, ufw,
# sshd, curl, helm and k3s are stubs that log their argv (and, for ssh, what reaches its stdin).
# =============================================================================
#   bash scripts/tests/k3s-node-bootstrap.test.sh
#
# What it proves (each refusal has a twin that differs in the one fact the script must see):
#   - the dry run prints every phase and makes no SSH connection and no change;
#   - inputs are refused before anything runs (SSH to the world, backup in the server's location, …);
#   - the firewall: 22 only from the allowlist, 80/443 public, 6443 denied and never allowed;
#   - k3s config: traefik + servicelb off, secrets encryption on, max-pods, Pod Security defaults;
#   - the pinned sha256 is verified for k3s and every chart (a mismatch installs nothing);
#   - idempotency: a second run writes no file, restarts nothing, does not reset the firewall;
#   - a node marked for another env is refused before any change (locally and over SSH);
#   - the RAID 1 check on a dedicated server; the Cloud-only CCM wiring;
#   - secrets travel only as files / stdin, never on a command line or in the output.
set -uo pipefail
cd "$(dirname "$0")/../.." || exit 2
# shellcheck source=scripts/tests/assert.sh
. scripts/tests/assert.sh
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
BIN=$TMP/bin; mkdir -p "$BIN"
export FAKE_DIR=$TMP/fake FAKE_LOG=$TMP/calls.log
mkdir -p "$FAKE_DIR"
SECRET_VALUE=VELERO-SECRET-NEVER-PRINTED-7f3a
TOKEN_VALUE=HCLOUD-TOKEN-NEVER-PRINTED-91bc

# The artefacts the fake network serves, and a pins file whose sha256 matches them.
printf 'fake k3s binary\n' > "$FAKE_DIR/k3s.bin"
mkdir -p "$FAKE_DIR/helmpkg/linux-amd64"; printf '#!/bin/sh\n' > "$FAKE_DIR/helmpkg/linux-amd64/helm"
tar -C "$FAKE_DIR/helmpkg" -czf "$FAKE_DIR/helm.tgz" linux-amd64/helm
for c in ingress-nginx cert-manager velero hcloud-cloud-controller-manager hcloud-csi; do printf 'chart %s\n' "$c" > "$FAKE_DIR/chart-$c.tgz"; done
sha() { sha256sum "$1" | cut -d' ' -f1; }
PINS=$TMP/pins.env
cat > "$PINS" <<EOF
K3S_VERSION=v1.35.10+k3s1
K3S_SHA256_AMD64=$(sha "$FAKE_DIR/k3s.bin")
HELM_VERSION=v4.2.2
HELM_SHA256_AMD64=$(sha "$FAKE_DIR/helm.tgz")
INGRESS_NGINX_CHART_VERSION=4.15.1
INGRESS_NGINX_CHART_SHA256=$(sha "$FAKE_DIR/chart-ingress-nginx.tgz")
CERT_MANAGER_CHART_VERSION=v1.16.1
CERT_MANAGER_CHART_SHA256=$(sha "$FAKE_DIR/chart-cert-manager.tgz")
VELERO_CHART_VERSION=8.1.0
VELERO_CHART_SHA256=$(sha "$FAKE_DIR/chart-velero.tgz")
HCLOUD_CCM_CHART_VERSION=1.39.3
HCLOUD_CCM_CHART_SHA256=$(sha "$FAKE_DIR/chart-hcloud-cloud-controller-manager.tgz")
HCLOUD_CSI_CHART_VERSION=2.24.2
HCLOUD_CSI_CHART_SHA256=$(sha "$FAKE_DIR/chart-hcloud-csi.tgz")
EOF

stub() { printf '#!/usr/bin/env bash\n%s\n' "$2" > "$BIN/$1"; chmod +x "$BIN/$1"; }
LOGLINE='echo "$(basename "$0") $*" >> "$FAKE_LOG"'
for c in apt-get sshd modprobe sysctl; do stub "$c" "$LOGLINE"; done
stub uname 'echo x86_64'
stub findmnt 'cat "$FAKE_DIR/rootsrc" 2>/dev/null || echo /dev/md2'
stub systemctl "$LOGLINE"'
case "$*" in
  "is-active --quiet k3s.service") [ -f "$FAKE_DIR/k3s.active" ] ;;
  "restart k3s.service") touch "$FAKE_DIR/k3s.active" ;;
esac'
stub ufw "$LOGLINE"'
case "$1" in status) [ -f "$FAKE_DIR/ufw.active" ] && echo "Status: active" || echo "Status: inactive" ;; esac
[ "$*" != "--force enable" ] || touch "$FAKE_DIR/ufw.active"'
stub curl "$LOGLINE"'
out=""; url=""; prev=""
for a in "$@"; do [ "$prev" = -o ] && out=$a; prev=$a; url=$a; done
case $url in */k3s) cp "${FAKE_K3S:-$FAKE_DIR/k3s.bin}" "$out" ;; *helm-*) cp "$FAKE_DIR/helm.tgz" "$out" ;; *) exit 22 ;; esac'
stub helm "$LOGLINE"'
case "$1" in
  pull) d=""; prev=""; for a in "$@"; do [ "$prev" = -d ] && d=$a; prev=$a; done
        src="$FAKE_DIR/chart-$2.tgz"; [ -z "${FAKE_BAD_CHART:-}" ] || [ "$2" != "$FAKE_BAD_CHART" ] || src="$FAKE_DIR/k3s.bin"
        cp "$src" "$d/$2.tgz" ;;
  version) echo v4.2.2 ;;
esac'
# k3s: `k3s kubectl --kubeconfig <f> …` answers from $FAKE_DIR; `k3s secrets-encrypt status` says Enabled.
stub k3s "$LOGLINE"'
[ "$1" = secrets-encrypt ] && { echo "Encryption Status: Enabled"; exit 0; }
[ "$1" = kubectl ] || exit 0
shift 3; all="$*"
case $all in
  *"get --raw /readyz"*) [ -z "${FAKE_API_DOWN:-}" ] ;;
  *"wait --for=condition=Ready"*) exit 0 ;;
  *"get configmap sovereign-os-environment"*) cat "$FAKE_DIR/marker" 2>/dev/null; exit 0 ;;
  *"allocatable.pods"*) echo 250 ;;
  *"get deploy traefik"*) exit 1 ;;
  *"get storageclass local-path"*) echo true ;;
  *"backupstoragelocations"*) echo Available ;;
  *"instance-type"*) echo "${FAKE_TYPE:-ccx33}" ;;
  *"--dry-run=client -o yaml"*) echo "kind: Secret" ;;
  *"apply -f -"*) body=$(cat); echo "$body" >> "$FAKE_DIR/applied.yaml"
     case $body in *"name: sovereign-os-environment"*) printf "%s" "$body" | sed -n "s/^  environment: //p" | tr -d "\n" > "$FAKE_DIR/marker" ;; esac ;;
esac'
# ssh: log argv, keep stdin (only the copy commands read it), answer the read-only probe.
stub ssh 'echo "ssh $*" >> "$FAKE_LOG"
case "$*" in
  *"/etc/os-release"*) echo "os=${FAKE_OS:-ubuntu-24.04}"; echo "client=${FAKE_CLIENT-198.51.100.7}"
                       echo "cfg=${FAKE_REMOTE_CFG:-}"; echo "k3s=${FAKE_REMOTE_K3S:-no}"
                       echo "api=${FAKE_REMOTE_API:-down}"; echo "marker=${FAKE_REMOTE_MARKER:-}" ;;
  *"cat > "*) cat >> "$FAKE_DIR/ssh-stdin" ;;
  *"tar -C"*) cat > /dev/null ;;
esac'

new_root() { # a fresh fake node: Ubuntu 24.04, an authorized key, a healthy RAID 1
  ROOT=$(mktemp -d "$TMP/root.XXXX")
  mkdir -p "$ROOT/etc" "$ROOT/root/.ssh" "$ROOT/proc"
  printf 'ID=ubuntu\nVERSION_ID=24.04\n' > "$ROOT/etc/os-release"
  echo 'ssh-ed25519 AAAAC3Nza operator' > "$ROOT/root/.ssh/authorized_keys"
  cat > "$ROOT/proc/mdstat" <<'MD'
Personalities : [raid1]
md0 : active raid1 nvme0n1p1[0] nvme1n1p1[1]
      33520640 blocks super 1.2 [2/2] [UU]
md2 : active raid1 nvme0n1p3[0] nvme1n1p3[1]
      1952279552 blocks super 1.2 [2/2] [UU]
unused devices: <none>
MD
  rm -f "$FAKE_DIR/marker" "$FAKE_DIR/k3s.active" "$FAKE_DIR/ufw.active" "$FAKE_DIR/applied.yaml" "$FAKE_DIR/ssh-stdin" "$FAKE_DIR/rootsrc"
}
CREDS=$TMP/velero-credentials; printf '[default]\naws_access_key_id = AK1\naws_secret_access_key = %s\n' "$SECRET_VALUE" > "$CREDS"
TOKEN=$TMP/hcloud-token; printf '%s\n' "$TOKEN_VALUE" > "$TOKEN"
COMMON=(--ssh-allow "198.51.100.7/32,2001:db8::/48" --server-location fsn1 --velero-bucket sos-prod-backups
        --velero-location nbg1 --velero-credentials-file "$CREDS")
boot() { # boot <args…> — run the bootstrap with the stubs first on PATH
  : > "$FAKE_LOG"
  out=$(PATH="$BIN:$PATH" BOOTSTRAP_ROOT="${ROOT:-}" BOOTSTRAP_VERSIONS_FILE="$PINS" BOOTSTRAP_SLEEP=0 BOOTSTRAP_WAIT_SECONDS=1 \
        bash scripts/bootstrap/k3s-node.sh "$@" 2>&1); rc=$?
  log=$(cat "$FAKE_LOG")
}

echo "== dry run over SSH: the whole plan, no connection, no change"
new_root
boot --env hetzner-prod --platform dedicated --ssh root@203.0.113.10 "${COMMON[@]}" --dry-run
rc_is "the dry run exits 0" 0
check "it ends with the dry-run verdict" "BOOTSTRAP_DRY_RUN_OK env=hetzner-prod platform=dedicated" "$out"
for phase in "preflight (read-only)" "packages:" "ssh: key-only" "firewall (ufw)" "k3s v1.35.10+k3s1" "environment marker" "ingress-nginx 4.15.1" "cert-manager v1.16.1" "Velero 8.1.0" "namespace agentic-os"; do
  check "the plan shows: $phase" "$phase" "$out"
done
check "it names the RAID check" "every md array is raid1" "$out"
check "and the k3s checksum it will enforce" "refuse unless sha256 = $(sed -n 's/^K3S_SHA256_AMD64=//p' "$PINS")" "$out"
holds "NO ssh call at all" test -z "$log"
holds "NO file written on the node" test ! -e "$ROOT/etc/rancher"
absent "the Velero secret is not in the plan" "$SECRET_VALUE" "$out"

echo "== inputs are refused before anything runs"
boot --env hetzner-prod --platform dedicated --local --yes --ssh-allow 0.0.0.0/0 --phases firewall
rc_is "NEGATIVE TWIN: --ssh-allow 0.0.0.0/0 is refused" 1
check "with the reason" "would open SSH to the whole internet" "$out"
boot --env hetzner-prod --platform dedicated --local --yes --phases firewall
rc_is "NEGATIVE TWIN: no --ssh-allow is refused" 1
boot --env hetzner-prod --platform dedicated --local --yes "${COMMON[@]/nbg1/fsn1}"
rc_is "NEGATIVE TWIN: a backup bucket in the server's own location is refused" 1
check "with the reason" "BACKUP_SAME_LOCATION" "$out"
boot --env prod --platform dedicated --local --yes "${COMMON[@]}"
rc_is "NEGATIVE TWIN: a STACKIT env name is refused" 1
boot --env hetzner-prod --platform dedicated --local --yes --ingress-mode loadbalancer "${COMMON[@]}"
rc_is "NEGATIVE TWIN: a load balancer on a dedicated server is refused" 1
boot --env hetzner-prod --platform dedicated --local --yes --storage hcloud-volumes "${COMMON[@]}"
rc_is "NEGATIVE TWIN: Cloud volumes on a dedicated server are refused" 1
boot --env hetzner-dev --platform cloud --local --yes "${COMMON[@]}"
rc_is "NEGATIVE TWIN: Cloud without --hcloud-token-file is refused" 1
boot --env hetzner-prod --platform dedicated --local "${COMMON[@]}"
rc_is "NEGATIVE TWIN: a real run without --yes is refused" 1
check "it asks for the dry run first" "run --dry-run first, then add --yes" "$out"
printf '[default]\nsomething = else\n' > "$TMP/badcreds"
boot --env hetzner-prod --platform dedicated --local --yes "${COMMON[@]/$CREDS/$TMP/badcreds}"
rc_is "NEGATIVE TWIN: a credentials file without the key lines is refused" 1
holds "none of the refusals reached the node" test -z "$log"

echo "== a full run on a fresh dedicated node"
new_root
boot --env hetzner-prod --platform dedicated --local --yes "${COMMON[@]}"
rc_is "the bootstrap exits 0" 0
check "it says so" "BOOTSTRAP_OK env=hetzner-prod platform=dedicated flavour=ax102" "$out"
check "the RAID 1 was verified" "software RAID 1 healthy: md0,md2; / on /dev/md2" "$out"
check "firewall: 22 from the first allowed range only" "ufw allow from 198.51.100.7/32 to any port 22 proto tcp" "$log"
check "firewall: 22 from the second allowed range" "ufw allow from 2001:db8::/48 to any port 22 proto tcp" "$log"
check "firewall: 80 public" "ufw allow 80/tcp" "$log"
check "firewall: 443 public" "ufw allow 443/tcp" "$log"
check "firewall: 6443 explicitly denied" "ufw deny 6443/tcp" "$log"
absent "firewall: 6443 never allowed" "allow 6443" "$log"
absent "firewall: 22 never opened to everyone" "ufw allow 22" "$log"
check "firewall: incoming denied by default" "ufw default deny incoming" "$log"
check "firewall: enabled" "ufw --force enable" "$log"
CFG=$(cat "$ROOT/etc/rancher/k3s/config.yaml")
check "k3s: traefik disabled" "- traefik" "$CFG"
check "k3s: servicelb disabled" "- servicelb" "$CFG"
check "k3s: secrets encryption at rest" "secrets-encryption: true" "$CFG"
check "k3s: max pods" "max-pods=250" "$CFG"
check "k3s: NodePorts on loopback only (DNAT bypasses ufw INPUT)" '"nodeport-addresses=127.0.0.1/32"' "$CFG"
check "k3s: Pod Security admission config" "admission-control-config-file=/etc/rancher/k3s/pod-security.yaml" "$CFG"
check "k3s: dedicated node labels its flavour" "node.kubernetes.io/instance-type=ax102" "$CFG"
absent "k3s: no external cloud provider on dedicated" "cloud-provider=external" "$CFG"
holds "k3s config is mode 600" test "$(stat -c %a "$ROOT/etc/rancher/k3s/config.yaml" 2>/dev/null || stat -f %Lp "$ROOT/etc/rancher/k3s/config.yaml")" = 600
PSA=$(cat "$ROOT/etc/rancher/k3s/pod-security.yaml")
check "PSA: baseline enforced by default" 'enforce: "baseline"' "$PSA"
check "PSA: restricted warned" 'warn: "restricted"' "$PSA"
check "PSA: exemptions" "namespaces: [kube-system, ingress-nginx, velero]" "$PSA"
check "the k3s binary is the verified one" "fake k3s binary" "$(cat "$ROOT/usr/local/bin/k3s")"
check "ssh: passwords off" "PasswordAuthentication no" "$(cat "$ROOT/etc/ssh/sshd_config.d/10-sovereign-os.conf")"
check "ssh: config tested before reload" "sshd -t" "$log"
check "unattended-upgrades: security only" '-security";' "$(cat "$ROOT/etc/apt/apt.conf.d/52sovereign-os-unattended")"
check "sysctl: OpenSearch max_map_count on the host" "vm.max_map_count = 262144" "$(cat "$ROOT/etc/sysctl.d/90-sovereign-os.conf")"
check "the marker is written" "hetzner-prod" "$(cat "$FAKE_DIR/marker")"
check "ingress-nginx from the verified chart, with the Hetzner values" "ingress-nginx-values.hetzner.yaml" "$log"
check "Velero to the other location's endpoint" "s3Url=https://nbg1.your-objectstorage.com" "$log"
check "the Velero key comes from the file" "create secret generic velero-credentials --from-file=cloud=$CREDS" "$log"
check "agentic-os: prod's Pod Security labels" "pod-security.kubernetes.io/enforce: privileged" "$(cat "$FAKE_DIR/applied.yaml")"
absent "the Velero secret is not in the output" "$SECRET_VALUE" "$out"
absent "the Velero secret is not on any command line" "$SECRET_VALUE" "$log"
absent "no CCM on a dedicated server" "hcloud-cloud-controller-manager" "$log"

echo "== idempotent: the same run again changes nothing"
boot --env hetzner-prod --platform dedicated --local --yes "${COMMON[@]}"
rc_is "the second run exits 0" 0
absent "no file is rewritten" "wrote     " "$out"
check "files are reported unchanged" "unchanged /etc/rancher/k3s/config.yaml" "$out"
check "the k3s binary is unchanged" "unchanged /usr/local/bin/k3s" "$out"
check "k3s is not restarted" "k3s unchanged and active: not restarted" "$out"
absent "systemctl restart k3s is not called" "systemctl restart k3s.service" "$log"
absent "the firewall is not reset" "ufw --force reset" "$log"
absent "sshd is not reloaded" "try-reload-or-restart ssh" "$log"

echo "== a node marked for another environment is refused before any change"
new_root; mkdir -p "$ROOT/usr/local/bin"; printf x > "$ROOT/usr/local/bin/k3s"; chmod +x "$ROOT/usr/local/bin/k3s"
printf hetzner-dev > "$FAKE_DIR/marker"
boot --env hetzner-prod --platform dedicated --local --yes "${COMMON[@]}"
rc_is "NEGATIVE TWIN: a hetzner-dev node is not bootstrapped as hetzner-prod" 1
check "with the reason" "WRONG_ENV_MARKER: this node is marked environment=hetzner-dev, not hetzner-prod" "$out"
absent "no package, firewall or k3s step ran" "ufw " "$log"
holds "no file was written" test ! -e "$ROOT/etc/rancher"
printf hetzner-prod > "$FAKE_DIR/marker"
boot --env hetzner-prod --platform dedicated --local --yes --phases preflight "${COMMON[@]}"
rc_is "the twin: a node already marked hetzner-prod passes the preflight" 0

echo "== over SSH: the probe refuses a wrongly marked node before shipping anything"
new_root
FAKE_REMOTE_K3S=yes FAKE_REMOTE_API=ok FAKE_REMOTE_MARKER=dev boot --env hetzner-prod --platform dedicated --ssh root@203.0.113.10 --yes "${COMMON[@]}"
rc_is "NEGATIVE TWIN: a remote node marked dev is refused" 1
check "with the reason" "WRONG_ENV_MARKER: root@203.0.113.10 is marked environment=dev" "$out"
absent "nothing was copied to it" "tar -C" "$log"
FAKE_OS=ubuntu-22.04 boot --env hetzner-prod --platform dedicated --ssh root@203.0.113.10 --yes "${COMMON[@]}"
rc_is "NEGATIVE TWIN: Ubuntu 22.04 is refused" 1
boot --env hetzner-prod --platform dedicated --ssh root@203.0.113.10 --yes "${COMMON[@]}"
rc_is "the twin: an unmarked Ubuntu 24.04 node gets the bootstrap" 0
check "host keys are checked strictly" "StrictHostKeyChecking=yes" "$log"
check "the bundle is shipped" "tar -C /root/sovereign-os-bootstrap -xf -" "$log"
check "the script runs on the node with --local" "bash /root/sovereign-os-bootstrap/scripts/bootstrap/k3s-node.sh --local --env hetzner-prod" "$log"
check "the Velero key reached the node over stdin" "$SECRET_VALUE" "$(cat "$FAKE_DIR/ssh-stdin")"
absent "but never on an ssh command line" "$SECRET_VALUE" "$log"
check "the node's copy of the secrets is deleted afterwards" "rm -rf /root/sovereign-os-bootstrap/secrets" "$log"

FAKE_REMOTE_K3S=yes FAKE_REMOTE_API=down FAKE_REMOTE_CFG=hetzner-dev boot --env hetzner-prod --platform dedicated --ssh root@203.0.113.10 --yes "${COMMON[@]}"
rc_is "NEGATIVE TWIN: API down, but the node's k3s config says hetzner-dev: refused" 1
check "from the offline label" "labelled sovereign-os/environment=hetzner-dev in /etc/rancher/k3s/config.yaml" "$out"
absent "nothing was copied" "tar -C" "$log"
FAKE_REMOTE_K3S=yes FAKE_REMOTE_API=down boot --env hetzner-prod --platform dedicated --ssh root@203.0.113.10 --yes "${COMMON[@]}"
rc_is "NEGATIVE TWIN: k3s installed, API down, no label: unreadable is refused, never 'no marker'" 1
check "named" "MARKER_UNREADABLE" "$out"
absent "nothing was copied" "tar -C" "$log"
FAKE_REMOTE_K3S=yes FAKE_REMOTE_API=down FAKE_REMOTE_CFG=hetzner-prod boot --env hetzner-prod --platform dedicated --ssh root@203.0.113.10 --yes "${COMMON[@]}"
rc_is "the twin: API down but labelled hetzner-prod — this env, the bootstrap goes on" 0

echo "== over SSH: the operator must stay inside --ssh-allow"
FAKE_CLIENT=192.0.2.99 boot --env hetzner-prod --platform dedicated --ssh root@203.0.113.10 --yes "${COMMON[@]}"
rc_is "NEGATIVE TWIN: a source address outside --ssh-allow is refused (the firewall would lock it out)" 1
check "named" "SSH_ALLOW_LOCKOUT: you reach root@203.0.113.10 from 192.0.2.99" "$out"
absent "nothing was copied" "tar -C" "$log"
FAKE_CLIENT=192.0.2.99 boot --env hetzner-prod --platform dedicated --ssh root@203.0.113.10 --yes --i-know-ssh-allow "${COMMON[@]}"
rc_is "--i-know-ssh-allow overrides it explicitly" 0
FAKE_CLIENT=2001:db8:0:1::5 boot --env hetzner-prod --platform dedicated --ssh root@203.0.113.10 --yes "${COMMON[@]}"
rc_is "an IPv6 source inside an allowed /48 passes" 0
check "and says so" "your source 2001:db8:0:1::5 is inside --ssh-allow" "$out"
FAKE_CLIENT='' boot --env hetzner-prod --platform dedicated --ssh root@203.0.113.10 --yes "${COMMON[@]}"
rc_is "NEGATIVE TWIN: an unknown source address is refused, not assumed fine" 1
printf 'k\n' > "$TMP/id_test"
boot --env hetzner-prod --platform dedicated --ssh root@203.0.113.10 --yes --ssh-key "$TMP/id_test" "${COMMON[@]}"
check "--ssh-key offers only that key" "-i $TMP/id_test -o IdentitiesOnly=yes" "$log"

echo "== locally: an unreadable API never counts as 'no marker'"
new_root; mkdir -p "$ROOT/usr/local/bin" "$ROOT/etc/rancher/k3s"; printf x > "$ROOT/usr/local/bin/k3s"; chmod +x "$ROOT/usr/local/bin/k3s"
printf 'node-label:\n  - "sovereign-os/environment=hetzner-dev"\n' > "$ROOT/etc/rancher/k3s/config.yaml"
cp "$ROOT/etc/rancher/k3s/config.yaml" "$TMP/cfg-before"
FAKE_API_DOWN=1 boot --env hetzner-prod --platform dedicated --local --yes "${COMMON[@]}"
rc_is "NEGATIVE TWIN: API down + another env in config.yaml: refused" 1
check "named" "WRONG_ENV_MARKER: this node is labelled sovereign-os/environment=hetzner-dev" "$out"
absent "no ufw reset" "ufw " "$log"
absent "no k3s restart" "systemctl" "$log"
holds "config.yaml untouched" cmp -s "$TMP/cfg-before" "$ROOT/etc/rancher/k3s/config.yaml"
rm "$ROOT/etc/rancher/k3s/config.yaml"
FAKE_API_DOWN=1 boot --env hetzner-prod --platform dedicated --local --yes "${COMMON[@]}"
rc_is "NEGATIVE TWIN: k3s installed, API down, no label: refused" 1
check "named" "MARKER_UNREADABLE" "$out"
absent "no change at all" "ufw " "$log"

echo "== the env check runs whatever --phases says (a phase subset cannot skip it)"
for ph in k3s firewall addons marker; do
  new_root; mkdir -p "$ROOT/etc/rancher/k3s"
  printf 'node-label:\n  - "sovereign-os/environment=hetzner-dev"\n' > "$ROOT/etc/rancher/k3s/config.yaml"
  cp "$ROOT/etc/rancher/k3s/config.yaml" "$TMP/cfg-before"
  boot --env hetzner-prod --platform dedicated --local --phases "$ph" --dry-run "${COMMON[@]}"
  rc_is "NEGATIVE TWIN: --phases $ph --dry-run on a node labelled hetzner-dev is refused" 1
  check "named" "WRONG_ENV_MARKER: this node is labelled sovereign-os/environment=hetzner-dev" "$out"
  boot --env hetzner-prod --platform dedicated --local --phases "$ph" --yes "${COMMON[@]}"
  rc_is "NEGATIVE TWIN: --phases $ph --yes on a node labelled hetzner-dev is refused" 1
  holds "and config.yaml is untouched (--phases $ph)" cmp -s "$TMP/cfg-before" "$ROOT/etc/rancher/k3s/config.yaml"
  absent "no command ran (--phases $ph)" "systemctl" "$log"
done
new_root; mkdir -p "$ROOT/etc/rancher/k3s"
printf 'node-label:\n  - "sovereign-os/environment=hetzner-prod"\n' > "$ROOT/etc/rancher/k3s/config.yaml"
boot --env hetzner-prod --platform dedicated --local --phases k3s --yes "${COMMON[@]}"
rc_is "the twin: --phases k3s on a node labelled hetzner-prod goes on" 0
check "and installs k3s" "installed /usr/local/bin/k3s" "$out"
new_root; mkdir -p "$ROOT/usr/local/bin"; printf x > "$ROOT/usr/local/bin/k3s"; chmod +x "$ROOT/usr/local/bin/k3s"
FAKE_API_DOWN=1 boot --env hetzner-prod --platform dedicated --local --phases addons --dry-run "${COMMON[@]}"
rc_is "NEGATIVE TWIN: --phases addons on an unreadable k3s is refused even as a dry run" 1
check "named" "MARKER_UNREADABLE" "$out"

echo "== the RAID 1 check (dedicated)"
new_root; sed -i.bak 's/\[UU\]/[U_]/' "$ROOT/proc/mdstat"
boot --env hetzner-prod --platform dedicated --local --yes --phases preflight "${COMMON[@]}"
rc_is "NEGATIVE TWIN: a degraded array is refused" 1
check "named" "RAID_DEGRADED" "$out"
new_root; sed -i.bak 's/ raid1 / raid0 /' "$ROOT/proc/mdstat"
boot --env hetzner-prod --platform dedicated --local --yes --phases preflight "${COMMON[@]}"
rc_is "NEGATIVE TWIN: raid0 is refused" 1
check "named" "RAID_NOT_RAID1" "$out"
new_root; rm "$ROOT/proc/mdstat"
boot --env hetzner-prod --platform dedicated --local --yes --phases preflight "${COMMON[@]}"
rc_is "NEGATIVE TWIN: no software RAID is refused" 1
check "named" "RAID_NOT_FOUND" "$out"
new_root; echo /dev/nvme0n1p3 > "$FAKE_DIR/rootsrc"
boot --env hetzner-prod --platform dedicated --local --yes --phases preflight "${COMMON[@]}"
rc_is "NEGATIVE TWIN: / outside the RAID is refused" 1
new_root; rm "$ROOT/proc/mdstat"
boot --env hetzner-prod --platform dedicated --local --yes --phases preflight --skip-raid-check "${COMMON[@]}"
rc_is "--skip-raid-check lets it pass" 0
check "but says so loudly" "the software RAID 1 is NOT verified" "$out"
new_root; rm "$ROOT/proc/mdstat"
boot --env hetzner-dev --platform cloud --local --yes --phases preflight --hcloud-token-file "$TOKEN" "${COMMON[@]}"
rc_is "a Cloud server needs no software RAID" 0

echo "== pinned checksums are enforced"
new_root; printf 'tampered\n' > "$TMP/evil-k3s"
FAKE_K3S=$TMP/evil-k3s boot --env hetzner-prod --platform dedicated --local --yes --phases k3s "${COMMON[@]}"
rc_is "NEGATIVE TWIN: a k3s binary with another sha256 is refused" 1
check "named" "K3S_CHECKSUM_MISMATCH" "$out"
holds "and not installed" test ! -e "$ROOT/usr/local/bin/k3s"
new_root
FAKE_BAD_CHART=velero boot --env hetzner-prod --platform dedicated --local --yes --phases addons "${COMMON[@]}"
rc_is "NEGATIVE TWIN: a chart with another sha256 is refused" 1
check "named" "CHART_CHECKSUM_MISMATCH: velero 8.1.0" "$out"
absent "and not installed" "helm upgrade --install velero" "$log"
for v in K3S_SHA256_AMD64 HELM_SHA256_AMD64 INGRESS_NGINX_CHART_SHA256 CERT_MANAGER_CHART_SHA256 VELERO_CHART_SHA256 HCLOUD_CCM_CHART_SHA256 HCLOUD_CSI_CHART_SHA256; do
  val=$(sed -n "s/^$v=//p" scripts/dev/platform-versions.env)
  case $val in
    [0-9a-f]*) if [ ${#val} -eq 64 ]; then ok "the committed pin $v is a sha256"; else bad "the committed pin $v is a sha256" "$val"; fi ;;
    *) bad "the committed pin $v is a sha256" "missing" ;;
  esac
done

echo "== Hetzner Cloud: the CCM, external cloud provider, the token from a file"
new_root
boot --env hetzner-dev --platform cloud --local --yes --hcloud-token-file "$TOKEN" "${COMMON[@]}"
rc_is "the Cloud bootstrap exits 0" 0
CFG=$(cat "$ROOT/etc/rancher/k3s/config.yaml")
check "k3s: external cloud provider" "cloud-provider=external" "$CFG"
check "k3s: built-in cloud controller off" "disable-cloud-controller: true" "$CFG"
absent "k3s: the CCM sets the instance type, not kubelet" "instance-type=" "$CFG"
check "the CCM is installed from its verified chart" "hcloud-cloud-controller-manager" "$log"
check "the token comes from the file" "create secret generic hcloud --from-file=token=$TOKEN" "$log"
absent "the token is not on a command line" "$TOKEN_VALUE" "$log"
absent "the token is not in the output" "$TOKEN_VALUE" "$out"
absent "local-path stays the default (no CSI unless asked)" "hcloud-csi" "$log"
check "the marker says hetzner-dev" "hetzner-dev" "$(cat "$FAKE_DIR/marker")"
check "agentic-os: dev's Pod Security labels (baseline enforced)" "pod-security.kubernetes.io/enforce: baseline" "$(cat "$FAKE_DIR/applied.yaml")"
new_root
boot --env hetzner-dev --platform cloud --local --yes --hcloud-token-file "$TOKEN" --storage hcloud-volumes --ingress-mode loadbalancer "${COMMON[@]}"
rc_is "Cloud volumes + load balancer: exits 0" 0
check "the CSI driver is installed" "hcloud-csi" "$log"
check "local-path stops being the default" "annotate storageclass local-path storageclass.kubernetes.io/is-default-class=false" "$log"
check "the load-balancer values are layered" "ingress-nginx-values.hetzner-lb.yaml" "$log"
check "the LB sits in the server's location" "load-balancer\\.hetzner\\.cloud/location=fsn1" "$log"
check "with an LB, NodePorts listen on loopback and the private network only" '"nodeport-addresses=127.0.0.1/32,10.0.0.0/8"' "$(cat "$ROOT/etc/rancher/k3s/config.yaml")"

finish k3s-node-bootstrap.test.sh || exit 1
echo "K3S_NODE_BOOTSTRAP_TESTS_OK"
