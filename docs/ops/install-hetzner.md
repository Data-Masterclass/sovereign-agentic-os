<!--
SPDX-License-Identifier: Apache-2.0
Copyright 2026 Borek Data Ventures UG (haftungsbeschränkt)
-->
# Installing on Hetzner: production on a dedicated AX102, dev on a Cloud CCX33

Hetzner is the second target next to STACKIT (owner decision 2026-11-29). Both Hetzner environments
run **single-node k3s**, so dev and prod are the same kind of cluster. Nothing changes for STACKIT:
its dev and prod stay as they are until the cut-over below.

**Order of work (owner, 2026-11-29): production first.** The AX102 is set up, tested and switched to
while STACKIT production keeps serving. Hetzner dev (the CCX33) follows later. Until it exists, the
dev gate of a Hetzner production release is STACKIT dev's green run for the same commit (see
[The gates](#the-gates-hetzner-prod-is-production)).

Steps marked **[owner]** need the owner's Hetzner account, money or DNS. Everything else is a command
from this repository.

## What it is

| | hetzner-prod | hetzner-dev |
|---|---|---|
| Machine | Dedicated **AX102**: Ryzen 9 7950X3D, 16 cores / 32 threads, 128 GB ECC, 2 × 1.92 TB NVMe | Cloud **CCX33**: 8 dedicated vCPU, 32 GB, 240 GB NVMe |
| Created by | Hand, in Hetzner Robot **[owner]** | OpenTofu, `deploy/envs/hetzner-dev/` |
| Disks | Software RAID 1 over both NVMe (Hetzner `installimage`), checked by the bootstrap | One Cloud disk (Hetzner keeps it redundant) |
| Cluster | k3s `v1.35.10+k3s1` (the Kubernetes minor STACKIT production runs), by `scripts/bootstrap/k3s-node.sh` | the same |
| Kube context | `hzagenticos` (`HETZNER_PROD_KUBE_CONTEXT`) | `hzagosdev` (`HETZNER_DEV_KUBE_CONTEXT`) |
| Marker `kube-public/sovereign-os-environment` | `environment: hetzner-prod` | `environment: hetzner-dev` |
| Chart values | the live release's own, plus `deploy/envs/hetzner-prod/values.hetzner-ax102.yaml` | `values.dev.yaml` + private overlay + `deploy/envs/hetzner-dev/values.hetzner-dev.yaml` |
| Capacity budget | `charts/sovereign-agentic-os/capacity.hetzner-ax102.yaml` | `charts/sovereign-agentic-os/capacity.hetzner-ccx33.yaml` |
| Ingress | ingress-nginx on host ports 80/443 | the same (a Hetzner Load Balancer is optional) |
| Storage | k3s `local-path` on the RAID 1 | `local-path` (Hetzner Cloud Volumes optional) |
| Backups | Velero → Hetzner Object Storage in **another location** than the server | the same |
| API server | port 6443 closed; reached through an SSH tunnel | the same |
| Hostname | `os.agentic.datamasterclass.com` after the cut-over; a temporary name before it | `hz-dev.agentic.datamasterclass.com` |

## Design choices, and why

**Env names, not a new dimension.** `hetzner-prod` and `hetzner-dev` are two more environment names
that `scripts/lib/env-guard.sh` knows. Each has a **kind**, and every script branches on the kind:
`hetzner-prod` is of kind `prod` and `hetzner-dev` of kind `dev` (`env-guard.sh --env <env>
--print-kind`). So `deploy.sh`, `release.sh`, `rollback.sh` and `smoke-test.sh` give `hetzner-prod`
exactly the production path (values derived from the live release, the pre-upgrade backup gate, CI
green, dev green, the recorded digest) without a second copy of it. A provider flag next to `--env`
would have needed a second set of guard rules and would let `--env prod --provider hetzner` point
STACKIT's prod rules at a new cluster. STACKIT's own behaviour is unchanged: with `--env dev`,
`--env prod` or no `--env`, the scripts run the same commands as before, and the existing tests pass
unchanged.

**The guard can never confuse them.** Every environment has its own context name and its own marker
value. The guard refuses a context that is another environment's name or API server, and the Hetzner
envs **require** their marker (STACKIT production still accepts no marker, as before). A cluster
marked `hetzner-prod` therefore fails every rule of `dev` and `hetzner-dev`, and a STACKIT cluster
can never pass as a Hetzner one. Tests: `scripts/tests/env-guard.test.sh`.

**Ingress: host ports.** ingress-nginx listens on the node's own ports 80 and 443
(`scripts/dev/ingress-nginx-values.hetzner.yaml`). The packet is DNAT'ed to the pod and not SNAT'ed,
so nginx sees the client's real IP, which the OS's `whitelist-source-range` annotations depend on.
A dedicated server has no cloud load balancer anyway, and on Cloud this costs nothing extra. The
trade-off: on one node, a controller upgrade drops connections for the seconds the new pod needs to
bind the ports. On Hetzner Cloud a Load Balancer is the alternative (`--ingress-mode loadbalancer`,
`ingress-nginx-values.hetzner-lb.yaml`). It costs an LB11 a month and needs the PROXY protocol at
both ends to keep the client IP. Both Hetzner envs default to host ports, so dev matches prod.

**Storage: local-path on the RAID 1.** k3s's `local-path` provisioner is the default StorageClass,
and the chart's `storageClass: ""` uses it. On the AX102 the volumes are directories on `/`, which
sits on the md RAID 1 mirror of the two NVMe. One disk can fail without data loss. The mirror is
**not** a backup: Velero and pg_dump are the backup. RAID 1 rather than RAID 0 or two separate
disks, because a single node has no second copy anywhere else, and 1.92 TB is plenty for this
workload. On Cloud, `--storage hcloud-volumes` installs the Hetzner CSI driver and makes
`hcloud-volumes` the default instead. It is not the default there, again so that dev matches prod.

**API server: never public.** ufw denies 6443 and the Cloud firewall has no rule for it. The
operator's kubeconfig points at `https://127.0.0.1:<port>`, reached through `ssh -L`. This also
means CI cannot deploy to a Hetzner env until a deploy path for it is designed (see
[Not done yet](#not-done-yet)).

**Pod Security.** k3s gets an admission configuration that enforces `baseline` and warns and audits
`restricted` in every namespace that has no label. `kube-system`, `ingress-nginx` (host ports) and
`velero` (the node agent's hostPath) are exempt. The chart labels the namespaces it wants
`restricted` itself. The bootstrap labels `agentic-os` per env:

- **hetzner-dev:** `baseline` enforced, the same as STACKIT dev (`scripts/dev/manifests/namespaces.yaml`).
- **hetzner-prod:** `privileged` enforced, with `baseline` warned and audited. This matches STACKIT
  production, where SKE enforces nothing and the OpenTelemetry pod-log reader mounts a read-only
  hostPath. Every pod that would fail `baseline` shows up in the audit and warnings first. The
  follow-up is to move the namespace to `baseline` (one label) once that list is empty.

**Secrets at rest.** k3s runs with `secrets-encryption: true`, and the bootstrap checks `k3s
secrets-encrypt status` before it goes on.

## The staged cut-over

The temporary mismatch should be short: while stages A to C run, STACKIT dev (SKE) tests the commits
that go to Hetzner production (k3s). A k3s-specific problem therefore shows up on hetzner-prod's
acceptance (stage B) rather than on dev. Stage D ends the mismatch.

**Stage A — AX102 bootstrapped, OS installed as `hetzner-prod`.** STACKIT production stays live and
DNS is untouched. Steps P1 to P9 below. The OS runs on a temporary hostname with an empty database.

**Stage B — acceptance on the new server:**
1. `scripts/smoke-test.sh --env hetzner-prod` passes, run by `release.sh` after the install and again by hand.
2. The acceptance journeys. The harness refuses any cluster that is not the marked STACKIT dev (it
   creates and deletes data). For a pre-cut-over production node that holds no real data yet, that
   needs a reviewed, one-time exception in `tests/e2e/kind/run.sh`. **That exception is not in this
   change: it is the owner's decision.** Until then, the same commit's journeys ran green on STACKIT
   dev (the dev gate), and the smoke test and the owner's click-through cover the node itself.
3. A Velero restore of a STACKIT production backup into the AX102 ([Migration](#migration-from-stackit)).
   Then the smoke test again and `scripts/check-gateway-parity-live.mjs --prod-env hetzner-prod`
   (both gateways serve the same models).
4. **[owner]** A click-through on the temporary hostname: sign in, Home, a chat, a dataset, a dashboard,
   an agent run, Monitoring.
5. **[owner]** A load test for the course case (see [Sizing](#sizing-the-course-use-case)).

**Stage C — cut-over:**
1. **[owner]** Announce a short write freeze. Then take the final backup on STACKIT production:
   `deploy/pre-upgrade-backup.sh`, which takes a fresh pg_dump and a Velero backup.
2. Restore that backup into the AX102 (the same procedure as B.3, into an emptied namespace).
3. `VALUES_OVERLAY` switches the hostnames to `os.agentic.datamasterclass.com` (one deploy, which runs
   all the prod gates).
4. **[owner]** Switch DNS at Cloudflare to the AX102's IP, as DNS only. cert-manager then issues the
   certificate over HTTP-01.
5. Run the smoke test on the real hostname.
6. **Keep STACKIT production for 2 weeks as the fallback.** Scale its os-ui to 0, or leave it running
   with no DNS. Going back means pointing DNS back. Delete it only after the owner says so.

**Stage D — later:** create hetzner-dev (the CCX33), make `dev.yml` deploy there, retire STACKIT dev.
From then on dev and prod are both k3s.

## Hetzner production, step by step

### P1 [owner] Account and access

- A Hetzner account with **Robot** (dedicated servers) and the **Cloud Console** (Object Storage
  lives there), with 2FA on both.
- Keep every private file under `~/.sovereign-os-secrets/` with mode 600 (the folder 700).

### P2 [owner] Order the AX102 and install Ubuntu 24.04 with software RAID 1

1. In Robot, order an **AX102** in an EU datacenter, for example **FSN1** (Falkenstein). Note the
   location: the backup bucket must be somewhere else.
2. Boot the **Rescue System** (Robot → Server → Rescue, Linux 64 bit, with your SSH key), SSH in, and
   run `installimage`. Pick *Ubuntu 24.04 LTS (noble) base* and set the config like this:

   ```
   DRIVE1 /dev/nvme0n1
   DRIVE2 /dev/nvme1n1
   SWRAID 1
   SWRAIDLEVEL 1
   HOSTNAME sovereign-os-prod-1
   PART /boot ext4 1024M
   PART /     ext4 all
   IMAGE /root/.oldroot/nfs/install/../images/Ubuntu-2404-noble-amd64-base.tar.gz
   ```

   `SWRAID 1` makes installimage build Linux software RAID (mdadm), and `SWRAIDLEVEL 1` mirrors every
   partition over both NVMe drives: `/boot` and `/` each become an md RAID 1 device. On a UEFI machine
   installimage adds its EFI partition itself. **Leave out the swap partition** installimage proposes:
   the kubelet's memory accounting assumes no swap, and the bootstrap warns when swap is on. Save,
   let it install, and `reboot`.
3. The bootstrap **verifies** the RAID before it changes anything. Every array in `/proc/mdstat` must be
   `raid1` with all members up (`[UU]`), and `/` must be on an md device. If not, it stops with
   `RAID_NOT_FOUND`, `RAID_NOT_RAID1`, `RAID_DEGRADED` or `RAID_ROOT_NOT_ON_MD`. `--skip-raid-check`
   exists only for a server with hardware RAID, and it says so loudly.

### P3 [owner] SSH

- installimage copies the rescue system's authorized key to `/root/.ssh/authorized_keys`. The
  bootstrap allows key-only login and refuses to continue when that file is empty.
- Add the server's host key to `~/.ssh/known_hosts` **after comparing its fingerprint** with the one
  installimage printed (`ssh-keyscan <ip>`, then `ssh-keygen -lf`). The bootstrap uses
  `StrictHostKeyChecking=yes` and will not connect to an unknown host.
- Note your fixed public IP(s) for `--ssh-allow`. Port 22 is open to those ranges only. Before it
  changes the firewall, the bootstrap checks that the address you connect from (the node's
  `SSH_CONNECTION`, IPv4 or IPv6) is inside `--ssh-allow`, and refuses otherwise
  (`SSH_ALLOW_LOCKOUT`). Pass `--i-know-ssh-allow` only when you come through a listed jump host.
- `--ssh-key <path>` makes the bootstrap offer exactly that key (`-i <path> -o IdentitiesOnly=yes`).
  The node allows **3** authentication attempts (`MaxAuthTries 3`). An SSH agent holding several
  keys may offer the wrong ones first and get `Too many authentication failures`, so use
  `--ssh-key` (or `IdentitiesOnly yes` in `~/.ssh/config`) rather than raising the limit.

### P4 [owner] Object Storage for the backups

The hcloud OpenTofu provider has no Object Storage resource, so this is a one-time manual step.

1. Cloud Console → Object Storage → create a bucket in a **different location than the server**, for
   example `nbg1` when the server is in FSN1. Name it, for example, `sovereign-os-prod-backups`.
   Keep it private.
2. Create S3 credentials. The secret is shown **once**. Write it to a file and never paste it anywhere else:

   ```bash
   install -d -m 700 ~/.sovereign-os-secrets/hetzner-prod
   ( umask 077; cat > ~/.sovereign-os-secrets/hetzner-prod/velero-credentials ) <<'EOF'
   [default]
   aws_access_key_id = <access key>
   aws_secret_access_key = <secret key>
   EOF
   ```

   The endpoint is `https://<location>.your-objectstorage.com`. The bootstrap builds it from
   `--velero-location` and refuses a location equal to `--server-location` (`BACKUP_SAME_LOCATION`).

### P5 Bootstrap the node

```bash
B=scripts/bootstrap/k3s-node.sh
ARGS=(--env hetzner-prod --platform dedicated --ssh root@<ax102-ip>
      --ssh-allow <your-ip>/32 --server-location fsn1
      --velero-bucket sovereign-os-prod-backups --velero-location nbg1
      --velero-credentials-file ~/.sovereign-os-secrets/hetzner-prod/velero-credentials)
$B "${ARGS[@]}" --dry-run      # the whole plan; NO connection is made
$B "${ARGS[@]}" --yes          # ships the bootstrap, runs it on the node, deletes the copied secret
```

The run does the following, in order: preflight (Ubuntu 24.04, amd64, the marker, the RAID);
unattended security upgrades and chrony; key-only SSH; ufw; the pinned k3s (sha256 checked); the
**marker** `environment=hetzner-prod`; then Helm, ingress-nginx, cert-manager with
`letsencrypt-prod`, Velero (its BackupStorageLocation must become `Available`), and the
`agentic-os` namespace. Every chart is pulled at its pinned version and its sha256 is checked before
it is installed. A second run changes nothing. A node that carries another environment's marker is
refused before anything happens (`WRONG_ENV_MARKER`). The environment is read from **two** places:
the label `sovereign-os/environment=<env>` that the bootstrap writes into
`/etc/rancher/k3s/config.yaml` (readable while the API server is down), and the marker ConfigMap.
Either one naming another env refuses. The check runs before **every** run, whatever `--phases` selects, dry runs included. A node that runs k3s but whose env can be read from neither
is refused too (`MARKER_UNREADABLE`): an unreachable API server never counts as "no marker". The full
reference is the header of `scripts/bootstrap/k3s-node.sh`.

### P6 Kubeconfig, tunnel, and the base values

```bash
scripts/bootstrap/k3s-node.sh --env hetzner-prod --ssh root@<ax102-ip> --fetch-kubeconfig
#   -> ~/.kube/hzagenticos.yaml (mode 600), context hzagenticos, server https://127.0.0.1:16443
ssh -N -L 127.0.0.1:16443:127.0.0.1:6443 root@<ax102-ip> &     # keep it open while you work
export KUBECONFIG=~/.kube/hzagenticos.yaml:~/.kube/config         # this shell only
bash scripts/lib/env-guard.sh --env hetzner-prod --context hzagenticos   # ENV_GUARD_OK
```

**[owner] The base values for the first install** are STACKIT production's own release values. This
is the same rule as `deploy.sh` (the live release is the source of truth): the same secrets, tabs,
model settings and users. Export them **read-only** and keep them private:

```bash
( umask 077; helm --kube-context dmagenticos get values agentic-os -n agentic-os -o yaml \
    > ~/.sovereign-os-secrets/hetzner-prod/values.base.yaml )
```

While DNS still points at STACKIT, the AX102 needs a **temporary hostname**. Put it in a private
overlay, for example `~/.sovereign-os-secrets/hetzner-prod/values.hetzner-prod.private.yaml`, with
`ingress.hosts.osUI`, `ingress.hosts.langfuse`, `osUI.publicUrl` and
`langfuse.langfuse.nextauth.url` set to, for example, `next.agentic.datamasterclass.com`. **[owner]**
Add that name at Cloudflare as an A record to the AX102's IP, DNS only. `VALUES_OVERLAY` takes **one**
file, so the off-cluster writer settings below go into the same private overlay.

#### Off-cluster writers

The base values are STACKIT production's, so every target outside the cluster in them belongs to
STACKIT: the OpenSearch S3 snapshot repository and its snapshot policy, the git-bundle backups, a
CloudNativePG WAL archive, and in Mode B the managed Postgres, OpenSearch or object storage. While
both productions run, the AX102 must not write into any of them. Two OpenSearch clusters writing to
one snapshot repository corrupt it. A second git-bundle writer breaks the hash chain. Two Postgres
instances archiving to one path destroy the backups.

- `deploy/envs/hetzner-prod/values.hetzner-ax102.yaml` turns `opensearchSnapshots.s3`,
  `backup.gitBundles` and `postgres.cnpg.backup` **off** by default.
- `scripts/lib/offsite-writers.py` runs in `deploy.sh` on **every** Hetzner deploy, the first install
  included, before anything changes. It refuses (`OFFSITE_WRITER_REFUSED`, listing each key and
  host) any enabled writer whose target is outside the cluster and is not Hetzner Object Storage
  (`<location>.your-objectstorage.com`), and any managed datastore shared with STACKIT.
- **OpenSearch's own S3 client.** If `opensearch.config["opensearch.yml"]` sets
  `s3.client.default.endpoint` to STACKIT (it does with `deploy/overlays/opensearch-s3-snapshots.stackit.yaml`),
  the deploy is refused even though the chart's snapshot flag is off. A *restored* OpenSearch keeps
  its snapshot repository and snapshot-management policy in the cluster state and keeps writing to
  wherever that client points. Fix it in the private overlay: copy the same `opensearch.yml` with
  `s3.client.default.endpoint: <location>.your-objectstorage.com` and the region set to that location,
  or without the `s3.client.*` lines. Replace the `opensearch-s3-keystore` Secret with a Hetzner key.
  After a restore, also delete the restored `stackit-s3` repository and its policy in OpenSearch.
- To turn a writer back on, point it at a Hetzner bucket in the private overlay. For example,
  `opensearchSnapshots.s3: {enabled: true, bucket: <b>, endpointHost: nbg1.your-objectstorage.com}`
  with its own key.

### P7 [owner] What the cluster needs besides the chart

- The registry pull secret the release names (`global.imagePullSecrets`) in `agentic-os`, created
  from a `read:packages` token file. Never type the token on a command line.
- The connection-credential key. If STACKIT production uses External Secrets with the STACKIT
  Secrets Manager, install `deploy/external-secrets/` on the AX102 too (the Secrets Manager is reached
  over the internet), or follow `docs/ops/connection-keys.md`. The key is excluded from backups by
  design, so a restore needs it from its own source.
- The LiteLLM models, created by hand in this environment's gateway after the install, with their
  own keys. This is the standing rule, and the parity check compares the catalogs.

### P8 Install the OS (the release gate, first install)

```bash
VALUES_OVERLAY=~/.sovereign-os-secrets/hetzner-prod/values.hetzner-prod.private.yaml \
  scripts/release.sh --env hetzner-prod --first-install --dry-run <new version>
VALUES_OVERLAY=~/.sovereign-os-secrets/hetzner-prod/values.hetzner-prod.private.yaml \
  scripts/release.sh --env hetzner-prod --first-install <new version>
```

**Which version.** The first Hetzner release is normally a **new** version cut from the current
`main`. It goes through the same gates as any release: CI green on the push, dev green for that
SHA, and the digest dev recorded. To install exactly the version STACKIT production runs instead,
check out that version's commit and pass `--sha <its commit>`. The tag `os-ui-v<version>` already
points at that commit, so `release.sh` resumes it rather than creating a new tag. Its dev-green run
must still be on record. `release.sh` then runs `deploy.sh --env hetzner-prod --first-install`, which:

- installs once, from `values.base.yaml`, `values.hetzner-ax102.yaml` and the private overlay;
- refuses the flag once a release exists (`FIRST_INSTALL_REFUSED`). Helm's own release Secrets
  are read explicitly, and a failed read is a refusal, never "no release";
- refuses any off-cluster writer that does not point at Hetzner (above);
- runs the capacity gate against the AX102 budget, and checks that the node's
  `node.kubernetes.io/instance-type` label says `ax102`;
- has no data to back up yet, so instead of the backup it requires Velero's BackupStorageLocation to
  be `Available` (`VELERO_NOT_READY` otherwise).

The gateway parity gate is skipped for the first install, loudly, because no gateway exists yet.
Create the models, then run it by hand (stage B). Every later deploy is a plain `release.sh --env
hetzner-prod <version>`, with the backup gate.

### P9 Measure the node

```bash
kubectl --context hzagenticos describe node | sed -n '/Allocatable/,/System Info/p'
```

Put the real `cpu` and `memory` into `charts/sovereign-agentic-os/capacity.hetzner-ax102.yaml`
(through a PR). The numbers there are **estimates until then**. Re-read `kube-system`'s requests
with `node scripts/check-capacity.mjs --compare-live hzagenticos …`.

## The gates: hetzner-prod is production

- `deploy.sh`, `rollback.sh` and `smoke-test.sh` take `--env hetzner-prod` and give it the prod path.
  That means the pre-upgrade backup before every upgrade and every rollback, and the prod-only
  smoke checks. The env guard refuses it on any cluster not marked `hetzner-prod`.
- `release.sh --env hetzner-prod <version>` runs the same gates as STACKIT production. The checkout is
  on main and clean. CI (`ci.yml` + `license-gate.yml`) is green on the push for that SHA. **The dev
  gate** is `dev.yml`'s job `dev-green` for the same SHA, together with the digest that run recorded.
  Until hetzner-dev exists, that run is STACKIT dev's. So a Hetzner production release gets only a
  commit, and an image digest, that STACKIT dev deployed, smoke-tested and passed the acceptance
  suite on. `--no-dev-gate` is refused for hetzner-prod. Then come the structure checks, the capacity
  gate (also against the AX102 budget), the gateway parity (`--prod-env hetzner-prod`), the tag,
  `deploy.sh` (with its backup gate) and the smoke test.
- Nothing deploys to hetzner-prod before the owner's explicit go. No workflow targets it (`prod.yml`
  stays STACKIT's), the API server is only reachable through the owner's SSH tunnel, and the release
  is run by hand.

## Sizing: the course use case

`deploy/envs/hetzner-prod/values.hetzner-ax102.yaml` plans the agent worker at
**`osUI.worker.concurrency: 16`** (the range is 12 to 16; STACKIT production runs 6). The worker gets
2Gi requested and 4Gi as the limit: about 395 MiB idle plus about 100 MiB per running run, from
[the 2026-11-27 course incident](2026-11-27-course-load-incident.md). On that day 6 slots covered 10
to 15 active participants. **The estimate for 16 slots is 30 to 50 participants working at the same
time. It is an estimate, to be confirmed by a load test on the AX102 before a course relies on it.**

- The node is unlikely to be the first limit. **The model provider's rate limits may cap first**:
  requests and tokens per minute on the STACKIT AI Model Serving key. Check them before the course,
  and watch the gateway's 429s in Monitoring during it.
- 16 slots open `10 + 2 × 15 = 40` connections in the worker's `agent_runs` pool. Check Postgres's
  `max_connections` on the first live run.
- The capacity gate today: CPU requests about 13 % and memory limits about 24 % of the estimated
  allocatable. That was measured with `values.dev.yaml` as a stand-in, because production's values
  are not in git. `deploy.sh` re-checks it with the real release values on every deploy.

## Hetzner dev (the CCX33), later: stage D

```bash
D=deploy/envs/hetzner-dev
cp $D/terraform.tfvars.example $D/terraform.tfvars      # set ssh_allow_cidrs; never 0.0.0.0/0
# [owner] a Hetzner Cloud project for dev; an API token (Read & Write) in ~/.sovereign-os-secrets/hetzner/hcloud-token (mode 600)
tofu -chdir=$D init -backend-config="path=$HOME/.sovereign-os-secrets/tofu/hetzner-dev.tfstate"
tofu -chdir=$D plan -out=hetzner-dev.tfplan \
  -target=hcloud_ssh_key.operator -target=hcloud_network.dev -target=hcloud_network_subnet.dev \
  -target=hcloud_firewall.dev -target=hcloud_primary_ip.ipv4 -target=hcloud_server.dev
#   review: "Plan: 6 to add, 0 to change, 0 to destroy"
tofu -chdir=$D apply hetzner-dev.tfplan                # exactly the reviewed, targeted plan
tofu -chdir=$D output -raw bootstrap_command           # the bootstrap with every non-secret input
tofu -chdir=$D output dns_record                       # [owner] the Cloudflare records (DNS only)
```

**Never run a plain `tofu apply`**, here or in any other root. Always use `-target`, as everywhere
in this repository. The state lives outside the repository, and `*.tfstate` is gitignored here in
case `init` ran without the flag. The token is read from `HCLOUD_TOKEN` or the file in
`hcloud_token_file`. It is never a variable value, so it cannot end up in a tfvars file.

Then:

1. **[owner]** Create the Object Storage bucket in `backup_location` (P4, with
   `~/.sovereign-os-secrets/hetzner-dev/velero-credentials`).
2. Run the bootstrap with `--platform cloud`. That installs the Hetzner cloud controller manager (it
   initialises the node and labels it `ccx33`) with the token from `--hcloud-token-file`.
3. Fetch the kubeconfig (`--fetch-kubeconfig`, port 26443).
4. Generate the dev secrets and deploy with `scripts/deploy.sh --env hetzner-dev --from-registry
   main-<sha>` (values.dev.yaml + private overlay + `values.hetzner-dev.yaml`, gated against the CCX33
   budget). Velero runs on dev too, so dev matches prod, with 1Gi limits.
5. Point `dev.yml` at it and retire STACKIT dev. **Both steps are follow-ups**
   ([Not done yet](#not-done-yet)).

## Migration from STACKIT

An outline. Every step is reviewed live in stage B before it is repeated for real in stage C.

1. **A read path to STACKIT's backups.** On the AX102, add a second, **read-only** Velero
   BackupStorageLocation for STACKIT's backup bucket. Use a `velero.io/v1 BackupStorageLocation`
   with `accessMode: ReadOnly`, provider `aws`, `s3Url`
   `https://object.storage.eu01.onstackit.cloud`, `s3ForcePathStyle: "true"`, and a credentials
   Secret made from a file holding a STACKIT key that can only **read** that bucket. Velero then
   lists STACKIT's backups.
2. **The StorageClass map.** STACKIT's PVCs name SKE's StorageClass. Read it with `kubectl --context
   dmagenticos -n agentic-os get pvc -o jsonpath='{..storageClassName}'`, then re-run the bootstrap
   with `--velero-storage-class-map <that class>=local-path`. This is Velero's documented
   `change-storage-class-config` mechanism.
3. **An empty target.** Restore into an `agentic-os` namespace that has no release. In stage B that
   means `helm uninstall` of the first install and deleting its PVCs. In stage C it is the same, so
   no data from the staging run is left.
4. **Restore** with a `velero.io/v1 Restore` from the chosen backup, for the namespaces `agentic-os`,
   `agentic-os-conn-secrets` and `agentic-apps`. Velero's file-system backup (kopia) restores the
   volumes into `local-path`. Postgres comes back from the **pg_dump** files, which travel in the
   MinIO volume, into a fresh pg (Velero skips live PGDATA by design; see
   [`../backups.md`](../backups.md)). The connection key comes from its own source (P7).
5. **Deploy over the restored release.** The release history travels with the namespace, so the next
   step is a plain `release.sh --env hetzner-prod <version>`. Its values come from the restored release,
   with `values.hetzner-ax102.yaml` on top, plus the staging-host overlay (stage B) or the real hosts
   (stage C). All gates apply.
6. **Check:** the smoke test, the gateway parity, the owner's click-through, and a row count of the
   main marts against STACKIT.
7. **The DNS switch, then keep STACKIT production 2 weeks** (stage C).

## Firewall

| Port | From | Why |
|---|---|---|
| 22/tcp | `--ssh-allow` ranges only (never `0.0.0.0/0`, refused) | the operator; key-only |
| 80/tcp | anywhere | ACME HTTP-01, and the redirect to HTTPS |
| 443/tcp | anywhere | the OS |
| 6443/tcp | **nowhere** (explicit `deny`) | the API server: SSH tunnel only |
| pod/service ranges 10.42/16, 10.43/16 | to the host and forwarded | k3s pod networking and the host-port DNAT |
| NodePorts 30000–32767 | loopback only (`nodeport-addresses=127.0.0.1/32`; with a Hetzner LB also 10.0.0.0/8) | see below |

**Forwarded traffic bypasses ufw's INPUT rules.** A host port or a NodePort is DNAT'ed to a pod
*before* the packet reaches INPUT, so it is judged by the FORWARD chain, where the route rule to the
pod network lets it through. ufw alone therefore cannot close a NodePort. That is why kube-proxy
binds NodePorts to loopback (k3s `kube-proxy-arg`), and why the only host ports are ingress-nginx's
80 and 443. The real-k3s smoke checks that a NodePort answers on 127.0.0.1 and not on the
runner's address. A workload that asks for a `hostPort` is refused in `agentic-os` on hetzner-dev
(`baseline`), and shows up as a warning and audit event on hetzner-prod.

On Cloud the Hetzner firewall (`deploy/envs/hetzner-dev/main.tf`) enforces the same rules in front
of the server, and ufw enforces them again on it.

## Patching

Unattended upgrades install **security** updates daily (Ubuntu's `-security` pocket, plus ESM when
it is enabled), with **no automatic reboot**. A single node restarts only in a planned window. When
`/var/run/reboot-required` exists, plan one: take the backup (`deploy/pre-upgrade-backup.sh`), reboot,
then run the smoke test. k3s is upgraded by changing its pin in `scripts/dev/platform-versions.env`
(version + sha256, through a PR) and re-running the bootstrap. It restarts k3s only when the binary
or its config changed.

## Costs (owner-supplied estimates; verify in Hetzner's configurator)

| Item | EUR / month |
|---|---|
| **hetzner-prod**: AX102, plus Object Storage, backups and traffic | **≈ 306**, plus a one-time setup fee |
| **hetzner-dev**: CCX33, plus primary IPv4, Object Storage, backups and traffic | **≈ 140** |

These are the owner's estimates of 2026-11-29. They are not verified here: check the AX102 and CCX33
prices, the setup fee, the Object Storage base price and the IPv4 price in Hetzner's configurator
before ordering. For comparison, STACKIT dev is about €416 a month
([`dev-environment.md`](dev-environment.md#sizing-and-cost)).

## What is proven offline, and what needs the first live run

**Proven offline, in CI:**

- `scripts/tests/k3s-node-bootstrap.test.sh`, against a fake node (stub ssh, ufw, systemctl, curl,
  helm and k3s):
  - the dry-run plan makes no connection and no change;
  - every input refusal;
  - the firewall rules;
  - the k3s config and Pod Security;
  - checksum refusals for k3s and charts;
  - idempotency;
  - the refusal of a wrong marker, locally and over SSH, from the offline config label too (an API that
    is down is never "no marker");
  - the SSH-allowlist lockout check (IPv4 and IPv6) and `--ssh-key`;
  - the env check running whatever `--phases` selects (a phase subset can never skip it, dry runs included);
  - NodePorts bound to loopback;
  - the RAID checks;
  - the Cloud CCM wiring;
  - secrets only from files and stdin.
- `scripts/tests/offsite-writers.test.sh`: only the parsed host counts (a Hetzner name in a STACKIT URL's path,
  look-alike hosts, IP literals and `*.svc.<public>` names are refused), `enabled: "true"` strings count as on,
  and every OpenSearch S3 client is checked, flat or nested.
- `scripts/tests/env-guard.test.sh`: the four-env guard; hetzner-prod is never dev; deploy, smoke and
  rollback refusals.
- `scripts/tests/deploy-capacity-gate.test.sh`, the real `deploy.sh` with a faked cluster:
  - hetzner-prod layers the AX102 profile, gates against its budget and checks the flavour;
  - the backup gate;
  - `--first-install`, and its refusals (Helm release Secrets read explicitly, an unreadable list refused);
  - the off-cluster writer guard on every hetzner-prod deploy (STACKIT targets refused, Hetzner
    Object Storage accepted, STACKIT production not subject to it);
  - STACKIT production unchanged.
- The job `hetzner-target` in `ci.yml`:
  - shellcheck;
  - `tofu fmt -check`, `validate`, and a `plan -refresh=false` whose API endpoint is a closed local
    port, so no request can reach Hetzner, with its negative twins;
  - both capacity budgets.
- `.github/workflows/k3s-bootstrap-smoke.yml`: the bootstrap's preflight, firewall, k3s and marker
  phases on a **real** Ubuntu 24.04 runner, with the real pinned k3s and real ufw. It checks:
  - pod DNS through the firewall;
  - Pod Security refusing a privileged pod;
  - secrets encryption, max-pods, no traefik or servicelb;
  - 6443 denied;
  - a NodePort answering on loopback only;
  - a second run that changes nothing;
  - the refusal as another env.

**Needs the first live run** (stage A/B):

- installimage's RAID layout on the real AX102;
- the add-ons phase end to end (Helm, ingress on host ports, cert-manager issuing over HTTP-01, Velero
  reaching Hetzner Object Storage);
- the SSH ship-and-run path against a real host;
- the real allocatable numbers (P9);
- the Hetzner CCM and CSI on Cloud;
- the OpenTofu apply;
- the first install with real production values;
- the Velero restore across providers;
- the course load test.

## Not done yet

- **Acceptance journeys on hetzner-prod:** they need an owner-approved, one-time harness exception
  (stage B.2).
- **CI deploys to a Hetzner env:** they need a design for reaching a closed API server, for example
  a self-hosted runner on the node or a WireGuard tunnel. Until then, Hetzner deploys run by hand.
- **The hetzner-dev secret bootstrap:** `scripts/dev/bootstrap-secrets.sh` reads STACKIT dev's
  OpenTofu state. Hetzner dev needs the same generator pointed at its own state and private
  directory. That is a stage D follow-up, together with switching `dev.yml` over.
- **The appliance future:** shipping k3s inside an image would redistribute its embedded GPL-2.0
  userland (k3s-root). That needs a reviewed `separate-program` exception and a source offer first
  (`licenses/components.tsv`).
