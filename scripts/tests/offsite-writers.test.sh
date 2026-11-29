#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Borek Data Ventures UG
# =============================================================================
# offsite-writers.test.sh — scripts/lib/offsite-writers.py judges the PARSED host, not the string.
# =============================================================================
#   bash scripts/tests/offsite-writers.test.sh
#
# Every bypass an independent review found has a negative case here, next to the twin that must pass:
# a Hetzner name in the PATH of a STACKIT URL, a look-alike host, an IP literal or a "*.svc.<public>"
# name taken for in-cluster, an `enabled: "true"` string, and the nested or second S3 client in
# opensearch.yml. The deploy-level behaviour is in deploy-capacity-gate.test.sh.
set -uo pipefail
cd "$(dirname "$0")/../.." || exit 2
# shellcheck source=scripts/tests/assert.sh
. scripts/tests/assert.sh
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
CHART=charts/sovereign-agentic-os/values.yaml

# judge <yaml text> — run the guard on the chart values plus one overlay; sets out, rc.
judge() { printf '%s\n' "$1" > "$TMP/o.yaml"; out=$(python3 scripts/lib/offsite-writers.py "$CHART" -f "$TMP/o.yaml" 2>&1); rc=$?; }
gb() { printf 'backup:\n  gitBundles:\n    enabled: true\n    bucket: b\n    endpoint: %s\n    endpointHost: ""\n' "$1"; }

echo "== the chart defaults are all in-cluster"
judge '{}'; rc_is "chart defaults pass" 0

echo "== only the parsed host counts as Hetzner"
judge "$(gb https://object.storage.eu01.onstackit.cloud/a.fsn1.your-objectstorage.com)"
rc_is "NEGATIVE: a Hetzner name in the PATH of a STACKIT URL is refused" 1
check "the host it names is STACKIT's" "backup.gitBundles.endpoint = object.storage.eu01.onstackit.cloud" "$out"
judge "$(gb 'https://object.storage.eu01.onstackit.cloud/?h=fsn1.your-objectstorage.com')"
rc_is "NEGATIVE: a Hetzner name in the QUERY is refused" 1
judge "$(gb https://fsn1.your-objectstorage.com.evil.example)"
rc_is "NEGATIVE: a look-alike host (suffix appended) is refused" 1
judge "$(gb https://your-objectstorage.com)"
rc_is "NEGATIVE: the bare apex (no location) is refused" 1
judge "$(gb https://fsn1.your-objectstorage.com)"
rc_is "twin: https://fsn1.your-objectstorage.com passes" 0
judge "$(gb //nbg1.your-objectstorage.com)"
rc_is "twin: //nbg1.your-objectstorage.com is judged by its parsed host (Hetzner) and passes" 0
judge "$(gb https://FSN1.Your-ObjectStorage.com:443/bucket)"
rc_is "twin: case and port do not matter, the host does" 0

echo "== in-cluster means a Kubernetes service name, nothing else"
judge $'langfuse:\n  s3:\n    endpoint: https://x.svc.onstackit.cloud'
rc_is "NEGATIVE: x.svc.onstackit.cloud is not in-cluster" 1
check "named" "langfuse.s3.endpoint = x.svc.onstackit.cloud" "$out"
judge $'langfuse:\n  s3:\n    endpoint: "http://[2001:db8::1]:9000"'
rc_is "NEGATIVE: an IPv6 literal is not in-cluster" 1
judge $'polaris:\n  s3:\n    endpoint: http://203.0.113.9:9000'
rc_is "NEGATIVE: an IPv4 literal is not in-cluster" 1
judge $'langfuse:\n  s3:\n    endpoint: http://minio.agentic-os.svc.cluster.local:9000'
rc_is "twin: minio.agentic-os.svc.cluster.local is in-cluster" 0
judge $'langfuse:\n  s3:\n    endpoint: http://minio.agentic-os.svc:9000'
rc_is "twin: minio.agentic-os.svc is in-cluster" 0

echo "== 'enabled' the way Helm reads it"
OS=$'opensearchSnapshots:\n  enabled: %s\n  s3:\n    enabled: %s\n    bucket: b\n    endpointHost: object.storage.eu01.onstackit.cloud'
# shellcheck disable=SC2059 # $OS is the format on purpose
judge "$(printf "$OS" '"true"' '"yes"')"
rc_is "NEGATIVE: enabled: \"true\" / \"yes\" (strings) count as enabled" 1
# shellcheck disable=SC2059
judge "$(printf "$OS" 'On' '1')"
rc_is "NEGATIVE: enabled: On / 1 count as enabled" 1
# shellcheck disable=SC2059
judge "$(printf "$OS" true '"false"')"
rc_is "twin: s3.enabled: \"false\" is off" 0
judge $'postgres:\n  enabled: "false"\n  external:\n    host: pg.flex.eu01.onstackit.cloud'
rc_is "NEGATIVE: postgres.enabled: \"false\" (string) + a managed host is refused" 1

echo "== every OpenSearch S3 client, flat or nested"
judge $'opensearch:\n  config:\n    opensearch.yml: |\n      s3:\n        client:\n          default:\n            endpoint: object.storage.eu01.onstackit.cloud'
rc_is "NEGATIVE: the nested form s3: client: default: endpoint: is refused" 1
check "named" "s3.client.*.endpoint = object.storage.eu01.onstackit.cloud" "$out"
judge $'opensearch:\n  config:\n    opensearch.yml: |\n      s3.client.default.endpoint: fsn1.your-objectstorage.com\n      s3.client.old.endpoint: object.storage.eu01.onstackit.cloud'
rc_is "NEGATIVE: a SECOND client pointing at STACKIT is refused (not only the first match)" 1
judge $'opensearch:\n  config:\n    opensearch.yml: |\n      s3.client:\n        default:\n          endpoint: object.storage.eu01.onstackit.cloud'
rc_is "NEGATIVE: the mixed form s3.client: default: endpoint: is refused" 1
judge $'opensearch:\n  config:\n    opensearch.yml: |\n      s3.client.default.endpoint: fsn1.your-objectstorage.com\n      s3:\n        client:\n          backup:\n            endpoint: nbg1.your-objectstorage.com'
rc_is "twin: every client on Hetzner passes" 0

finish offsite-writers.test.sh || exit 1
echo "OFFSITE_WRITERS_TESTS_OK"
