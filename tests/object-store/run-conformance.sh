#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Borek Data Ventures UG (haftungsbeschränkt)
#
# FEATURE:    CI S3 conformance gate for the bundled object store (MinIO -> SeaweedFS, spec
#             docs/superpowers/specs/2026-11-27-minio-to-seaweedfs-design.md, "Compensating controls").
# USER STORY: As an operator I want a SeaweedFS image bump, or a change to how the chart starts it, to fail CI when it
#             breaks an S3 operation an OS component uses, or no longer fits the memory limit the chart gives it.
# ARCHITECTURE:
#   - Renders the chart's own SeaweedFS Deployment and IAM Secret (helm template, dev values with the flag on) and
#     starts EXACTLY that: the pinned image, the rendered command, args and env, the rendered memory limit as the
#     container's cgroup limit, read-only root filesystem, uid/gid 1000, the rendered s3.json mounted where the pod
#     mounts it. Nothing is re-typed here, so the test cannot drift from the chart.
#   - Runs charts/sovereign-agentic-os/files/object-store/s3_conformance.py (boto3) against it, including STS
#     AssumeRole with the trial role, then fails if the container was OOM-killed or restarted.
#   - Needs docker, helm (+ chart dependencies, scripts/lib/helm-deps.sh), python3 with boto3 and pyyaml.
#   - Throwaway credentials, generated per run; nothing leaves the runner.
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
CHART="$ROOT/charts/sovereign-agentic-os"
WORK=$(mktemp -d "${S3_CONFORMANCE_WORK_PARENT:-${TMPDIR:-/tmp}}/s3c.XXXXXX")
NAME=soa-s3-conformance-$$
VOL=$NAME-data
PORT=${S3_CONFORMANCE_PORT:-19500}
cleanup() {
  docker rm -f "$NAME" >/dev/null 2>&1 || true
  docker volume rm "$VOL" >/dev/null 2>&1 || true
  rm -rf "$WORK"
}
trap cleanup EXIT

AK="ci$(head -c 8 /dev/urandom | od -An -tx1 | tr -d ' \n')"
SK="$(head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n')"
helm template agentic-os "$CHART" -n agentic-os --skip-schema-validation \
  -f "$ROOT/values.dev.yaml" --set global.allowChartDefaultSecrets=true \
  --set objectStorage.seaweedfs.enabled=true --set objectStorage.seaweedfs.trial.enabled=true \
  --set "objectStorage.local.accessKey=$AK" --set "objectStorage.local.secretKey=$SK" \
  --show-only templates/base/object-storage/seaweedfs.yaml > "$WORK/render.yaml"

python3 - "$WORK" <<'PY'
import json, os, sys, yaml
work = sys.argv[1]
docs = [d for d in yaml.safe_load_all(open(f"{work}/render.yaml")) if d]
dep = next(d for d in docs if d["kind"] == "Deployment" and d["metadata"]["name"] == "seaweedfs")
sec = next(d for d in docs if d["kind"] == "Secret")
c = dep["spec"]["template"]["spec"]["containers"][0]
mounts = {m["name"]: m["mountPath"] for m in c["volumeMounts"]}
lim = c["resources"]["limits"]["memory"]
units = {"Ki": 1024, "Mi": 1024**2, "Gi": 1024**3}
mem = next((int(lim[:-2]) * v for k, v in units.items() if lim.endswith(k)), None) or int(lim)
os.makedirs(f"{work}/iam", exist_ok=True)
open(f"{work}/iam/s3.json", "w").write(sec["stringData"]["s3.json"])
iam = json.loads(sec["stringData"]["s3.json"])
trial_role = next(r["roleArn"] for r in iam["roles"] if r["roleName"] == "seaweedfs-trial")
trial_bucket = next(p for p in iam["policies"] if p["name"] == "seaweedfs-trial-rw")["document"]["Statement"][0]["Resource"][0].split(":::")[1]
with open(f"{work}/env.sh", "w") as f:
    f.write(f"IMAGE={c['image']!r}\nMEM={mem}\nIAM_DIR={mounts['iam']!r}\nDATA_DIR={mounts['data']!r}\n")
    f.write(f"TRIAL_ROLE={trial_role!r}\nTRIAL_BUCKET={trial_bucket!r}\n")
    f.write("CMD=(" + " ".join(repr(x) for x in c["command"] + c["args"]) + ")\n")
    f.write("ENVS=(" + " ".join(repr(f"{e['name']}={e['value']}") for e in c.get("env", []) if "value" in e) + ")\n")
PY
# shellcheck disable=SC1091
. "$WORK/env.sh"
echo "s3-conformance: image $IMAGE, memory limit $((MEM / 1048576)) MiB, ${#CMD[@]} rendered command words"

docker volume create "$VOL" >/dev/null
# The PVC is group-writable for fsGroup 1000 in the pod; a fresh docker volume is root's, so hand it to uid 1000 once.
docker run --rm --entrypoint /bin/sh -v "$VOL:/data" "$IMAGE" -c 'chown 1000:1000 /data'
chmod 0755 "$WORK/iam"; chmod 0444 "$WORK/iam/s3.json"
envargs=(); for e in "${ENVS[@]}"; do envargs+=(-e "$e"); done
docker run -d --name "$NAME" --read-only --user 1000:1000 --cap-drop ALL --security-opt no-new-privileges \
  --memory "$MEM" --memory-swap "$MEM" --tmpfs /tmp:size=64m \
  -v "$VOL:$DATA_DIR" -v "$WORK/iam:$IAM_DIR:ro" -p "127.0.0.1:$PORT:9000" \
  "${envargs[@]}" --entrypoint "${CMD[0]}" "$IMAGE" "${CMD[@]:1}" >/dev/null

for _ in $(seq 1 60); do
  curl -fsS "http://127.0.0.1:$PORT/healthz" >/dev/null 2>&1 && break
  sleep 1
done
curl -fsS "http://127.0.0.1:$PORT/healthz" >/dev/null || { docker logs "$NAME" 2>&1 | tail -40 || true; echo "s3-conformance: SeaweedFS did not become healthy"; exit 1; }

rc=0
S3_ENDPOINT="http://127.0.0.1:$PORT" AWS_ACCESS_KEY_ID="$AK" AWS_SECRET_ACCESS_KEY="$SK" \
  S3_BUCKET="$TRIAL_BUCKET" STS_ROLE_ARN="$TRIAL_ROLE" STS_DENIED_BUCKET="$TRIAL_BUCKET-denied" \
  python3 "$CHART/files/object-store/s3_conformance.py" || rc=$?

state=$(docker inspect "$NAME" --format '{{.State.Status}} oom={{.State.OOMKilled}} restarts={{.RestartCount}}')
echo "s3-conformance: container $state"
case "$state" in
  "running oom=false restarts=0") ;;
  *) { docker logs "$NAME" 2>&1 | grep -E '^[EF]' | tail -20; } || true; echo "s3-conformance: SeaweedFS did not survive the suite inside its chart memory limit"; rc=1 ;;
esac
exit "$rc"
