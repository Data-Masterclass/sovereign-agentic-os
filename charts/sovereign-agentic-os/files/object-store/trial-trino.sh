#!/bin/bash
# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Borek Data Ventures UG (haftungsbeschränkt)
#
# FEATURE:    The SeaweedFS dev trial, Trino step (spec docs/superpowers/specs/2026-11-27-minio-to-seaweedfs-design.md §7
#             item 2): Trino 476 writes Iceberg tables through Polaris onto SeaweedFS, multipart included.
# USER STORY: As the owner I want the exact Trino version the OS runs to prove CTAS (multipart), INSERT, optimize,
#             expire_snapshots and remove_orphan_files against SeaweedFS, without touching the live Trino or catalog.
# ARCHITECTURE:
#   - Runs in the chart's own Trino image inside the helm test Job, as a PRIVATE single-node Trino: no Service, no
#     ingress policy admits it, it lives only for this step. Its one Iceberg catalog `trial` is configured exactly like
#     the OS's (soa.icebergRestCatalogProps: REST to Polaris, OAuth2, native S3, path-style, static keys,
#     vended-credentials off) except that the warehouse is the TRIAL catalog and s3.endpoint is SeaweedFS.
#   - Data comes from Trino's built-in tpch connector, so no external data is needed: the default tpch.sf1.orders
#     gives a ~30 MB Parquet data file, above the 16 MiB part size, so it is written with an S3 multipart upload.
#   - Every statement's result is checked; the final row count goes to /shared/trino-rowcount for the pyiceberg step.
#   - Upstream: https://trino.io/docs/476/connector/iceberg.html , https://trino.io/docs/476/object-storage/file-system-s3.html
set -euo pipefail
: "${TRIAL_CATALOG:?}" "${TRIAL_NAMESPACE:?}" "${S3_ENDPOINT:?}" "${TRINO_SOURCE_TABLE:?}"
# Isolation guard (the render and trial.py check it too): never a live catalog, never the MinIO endpoint. The setup step
# before this one has already verified that the catalog's storage and STS endpoints are SeaweedFS.
case ",lakehouse,${RESERVED_CATALOGS:-}," in *",$TRIAL_CATALOG,"*) echo "TRIAL FAILED: $TRIAL_CATALOG is a live catalog"; exit 1 ;; esac
case "$S3_ENDPOINT" in http://minio:*|http://minio.*|https://minio:*|https://minio.*) echo "TRIAL FAILED: $S3_ENDPOINT is MinIO"; exit 1 ;; esac
CLIENT_ID=$(printf '%s' "$BOOTSTRAP_CREDS" | cut -d, -f2)
CLIENT_SECRET=$(printf '%s' "$BOOTSTRAP_CREDS" | cut -d, -f3)
export POLARIS_CREDENTIAL="$CLIENT_ID:$CLIENT_SECRET"
ETC=/tmp/trino-etc
mkdir -p "$ETC/catalog" /data/trino
cp /trial-config/config.properties /trial-config/jvm.config /trial-config/node.properties /trial-config/log.properties "$ETC/"
cp /trial-config/tpch.properties "$ETC/catalog/tpch.properties"
# Secrets reach Trino only through ${ENV:...} substitution (https://trino.io/docs/476/security/secrets.html).
cat > "$ETC/catalog/trial.properties" <<EOF
connector.name=iceberg
iceberg.catalog.type=rest
iceberg.rest-catalog.uri=${POLARIS_URL:-http://polaris:8181}/api/catalog
iceberg.rest-catalog.warehouse=${TRIAL_CATALOG}
iceberg.rest-catalog.security=OAUTH2
iceberg.rest-catalog.oauth2.credential=\${ENV:POLARIS_CREDENTIAL}
iceberg.rest-catalog.oauth2.scope=PRINCIPAL_ROLE:ALL
iceberg.rest-catalog.vended-credentials-enabled=false
iceberg.expire-snapshots.min-retention=0s
iceberg.remove-orphan-files.min-retention=0s
fs.native-s3.enabled=true
s3.endpoint=${S3_ENDPOINT}
s3.region=${S3_REGION:-us-east-1}
s3.path-style-access=true
s3.aws-access-key=\${ENV:AWS_ACCESS_KEY_ID}
s3.aws-secret-key=\${ENV:AWS_SECRET_ACCESS_KEY}
EOF

/usr/lib/trino/bin/launcher run --etc-dir="$ETC" > /tmp/trino-server.log 2>&1 &
SERVER=$!
trap 'kill "$SERVER" 2>/dev/null || true' EXIT
for i in $(seq 1 90); do
  if trino --server localhost:8080 --execute "SELECT 1" >/dev/null 2>&1; then break; fi
  if ! kill -0 "$SERVER" 2>/dev/null; then tail -50 /tmp/trino-server.log; echo "TRIAL FAILED: Trino exited"; exit 1; fi
  sleep 2
done

T="trial.${TRIAL_NAMESPACE}.lineitem"
# The CLI's stderr (jline notices, errors) goes to a file: evidence lines carry results only, a failure prints it.
q() { trino --server localhost:8080 --output-format TSV --execute "$1" 2>/tmp/trino-cli.err || { tail -20 /tmp/trino-cli.err; return 1; }; }
step() { # step <label> <sql>
  local t0; t0=$(date +%s)
  if ! out=$(q "$2"); then
    echo "$out" | tail -20; grep -E 'ERROR|FAILED' /tmp/trino-server.log | tail -20
    kill -0 "$SERVER" 2>/dev/null || echo "the Trino server process is gone (killed, e.g. by the container memory limit)"
    echo "TRIAL FAILED: $1"; exit 1
  fi
  echo "EVIDENCE trino_$1=ok ($(( $(date +%s) - t0 ))s) ${out//$'\n'/ }" | cut -c1-300
}
step schema "CREATE SCHEMA IF NOT EXISTS trial.${TRIAL_NAMESPACE}"
step drop_previous "DROP TABLE IF EXISTS $T"
step ctas "CREATE TABLE $T WITH (format = 'PARQUET') AS SELECT * FROM ${TRINO_SOURCE_TABLE}"
src=$(q "SELECT count(*) FROM ${TRINO_SOURCE_TABLE}")
n=$(q "SELECT count(*) FROM $T")
echo "EVIDENCE trino_ctas_rowcount=$n (source $src)"
[ "$n" = "$src" ] || { echo "TRIAL FAILED: CTAS wrote $n rows, source has $src"; exit 1; }
step file_sizes "SELECT count(*) AS files, max(file_size_in_bytes) AS largest_bytes, sum(file_size_in_bytes) AS total_bytes FROM \"trial\".\"${TRIAL_NAMESPACE}\".\"lineitem\$files\""
largest=$(q "SELECT max(file_size_in_bytes) FROM \"trial\".\"${TRIAL_NAMESPACE}\".\"lineitem\$files\"")
# Trino's native S3 writer switches to multipart above s3.streaming.part-size (16 MB by default).
[ "$largest" -gt 16777216 ] || { echo "TRIAL FAILED: largest data file is $largest bytes, below the multipart threshold; use a larger trinoSourceTable"; exit 1; }
echo "EVIDENCE trino_multipart=largest data file $largest bytes (> 16 MiB part size: written as an S3 multipart upload)"
# The same table at the tiny scale (tpch.sf1.orders -> tpch.tiny.orders): same columns, a second snapshot.
TINY=$(printf '%s' "$TRINO_SOURCE_TABLE" | sed -E 's/^tpch\.[^.]+\./tpch.tiny./')
step insert "INSERT INTO $T SELECT * FROM $TINY"
tiny=$(q "SELECT count(*) FROM $TINY")
want=$(( src + tiny ))
step optimize "ALTER TABLE $T EXECUTE optimize"
step expire_snapshots "ALTER TABLE $T EXECUTE expire_snapshots(retention_threshold => '0s')"
step remove_orphan_files "ALTER TABLE $T EXECUTE remove_orphan_files(retention_threshold => '0s')"
step snapshots "SELECT count(*) FROM \"trial\".\"${TRIAL_NAMESPACE}\".\"lineitem\$snapshots\""
final=$(q "SELECT count(*) FROM $T")
echo "EVIDENCE trino_final_rowcount=$final (expected $want after INSERT, optimize, expire_snapshots, remove_orphan_files)"
[ "$final" = "$want" ] || { echo "TRIAL FAILED: final count $final, expected $want"; exit 1; }
printf '%s' "$final" > /shared/trino-rowcount
echo "TRIAL trino: Trino 476 Iceberg writes (CTAS multipart, INSERT, optimize, expire_snapshots, remove_orphan_files) PROVEN"
