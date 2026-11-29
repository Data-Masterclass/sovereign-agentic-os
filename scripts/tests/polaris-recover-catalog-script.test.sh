#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Borek Data Ventures UG (haftungsbeschränkt)
#
# scripts/ops/polaris-recover-catalog.sh refuses before it touches any cluster: a missing --context, a
# context the kubeconfig does not hold, a flag without its value (also as the last argument), an
# unknown flag — each exit 2 with a reason. Runs against an empty throwaway KUBECONFIG, so no call can
# reach a real cluster.
set -uo pipefail
cd "$(dirname "$0")/../.."
. scripts/tests/assert.sh
S=scripts/ops/polaris-recover-catalog.sh
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
printf 'apiVersion: v1\nkind: Config\nclusters: []\ncontexts: []\nusers: []\n' > "$T/kubeconfig"
r() { out=$(KUBECONFIG="$T/kubeconfig" bash "$S" "$@" 2>&1); rc=$?; }

r;                                  rc_is "no --context: refused" 2; check "  saying so" "--context is required" "$out"
r --context;                        rc_is "--context as the last argument: refused (not a shift error)" 2; check "  saying so" "--context needs a value" "$out"
r --context --apply;                rc_is "--context followed by a flag: refused" 2; check "  saying so" "--context needs a value" "$out"
r --context x --written-before;     rc_is "--written-before without a value: refused" 2; check "  saying so" "--written-before needs a value" "$out"
r --context x --namespace "";       rc_is "an empty value: refused" 2
r --bogus;                          rc_is "an unknown flag: refused" 2; check "  saying so" "unknown argument --bogus" "$out"
r --context nope;                   rc_is "a context the kubeconfig does not hold: refused" 2; check "  saying so" "listed 0 times" "$out"
r --mark-done --context nope; rc_is "--mark-done is a flag (parsed, then the unknown context refuses)" 2; check "  saying so" "listed 0 times" "$out"
r --help;                           rc_is "--help exits 0" 0; check "  with the usage" "--context <ctx>" "$out"
finish polaris-recover-catalog-script && echo POLARIS_RECOVER_SCRIPT_OK
