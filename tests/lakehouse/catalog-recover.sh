#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Borek Data Ventures UG (haftungsbeschränkt)
#
# Catalog-recovery proof on the running lakehouse harness (incident 2026-11-29): runs
# tests/lakehouse/catalog_recover_int.py in the `catalog-recover` service — the hook Job's image, env
# and script as the chart renders them — against the harness's real Polaris (Postgres) and MinIO.
#
#   bash tests/lakehouse/up.sh && bash tests/lakehouse/catalog-recover.sh
set -euo pipefail
cd "$(dirname "$0")/../.."
WORK=$(cat "${TMPDIR:-/tmp}/${LH_PROJECT:-soa-lakehouse}.work")
[ -f "$WORK/env/catalog-recover.env" ] || { echo "catalog-recover.sh: $WORK/env/catalog-recover.env missing (re-run up.sh)"; exit 1; }
docker compose -f tests/lakehouse/compose.yaml --env-file "$WORK/compose.all.env" --profile recover \
  run --rm --no-deps --entrypoint python3 catalog-recover /lh-tests/catalog_recover_int.py
