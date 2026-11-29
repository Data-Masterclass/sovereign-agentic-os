#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Borek Data Ventures UG (haftungsbeschränkt)
#
# Pilot-install fixes for Polaris and the install hooks, on the rendered chart:
#   - Polaris persists to Postgres (relational-jdbc) by default on every profile; in-memory is opt-in;
#   - the JVM heap is a bounded share of the container limit (JAVA_MAX_MEM_RATIO, read by the image's
#     run-java.sh), on the server AND the bootstrap admin tool;
#   - northpeak-marts-init ensures the `lakehouse` catalog itself before it uses it;
#   - every hook Job of this chart (not the subcharts') keeps a FAILED run inspectable: Helm deletes
#     it only on success (before-hook-creation,hook-succeeded) and no TTL deletes it behind Helm's back;
#   - the catalog-recovery hook (incident 2026-11-29): on by default, after polaris-catalog-init and before every
#     hook that creates tables, restricted pod security, secrets by secretKeyRef only, dry-run and cutoff values,
#     the script in its ConfigMap byte-identical to files/polaris/recover_catalog.py, off when disabled.
set -uo pipefail
cd "$(dirname "$0")/../.."
. scripts/tests/assert.sh
CHART=charts/sovereign-agentic-os
ls "$CHART"/charts/*.tgz >/dev/null 2>&1 || { [ -n "${CI:-}" ] && { echo "subcharts missing"; exit 1; }; echo "SKIP: subcharts not built"; exit 0; }
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
r() { out=$(helm template t "$CHART" -n agentic-os --skip-schema-validation --set global.allowChartDefaultSecrets=true "$@" 2>"$T/err"); rc=$?; err=$(cat "$T/err"); printf '%s' "$out" > "$T/r.yaml"; }
q() { python3 - "$T/r.yaml" "$@" <<'PY'
import sys, yaml
docs = [d for d in yaml.safe_load_all(open(sys.argv[1])) if d]
what = sys.argv[2]
def obj(kind, name): return next((d for d in docs if d["kind"] == kind and d["metadata"]["name"] == name), None)
def env(c, n): return next((e.get("value") for e in c.get("env", []) if e["name"] == n), None)
if what == "polaris":
    s = obj("Deployment", "polaris")["spec"]["template"]["spec"]
    srv = s["containers"][0]; boot = next((c for c in s.get("initContainers", []) if c["name"] == "bootstrap"), {})
    print(env(srv, "POLARIS_PERSISTENCE_TYPE"), env(srv, "JAVA_MAX_MEM_RATIO"), env(boot, "JAVA_MAX_MEM_RATIO"), srv["resources"]["limits"]["memory"])
elif what == "marts-init":
    j = obj("Job", "northpeak-marts-init")
    print(" ".join(c["name"] for c in j["spec"]["template"]["spec"]["initContainers"]) if j else "<absent>")
elif what == "leak":
    # The root secret may appear ONLY inside Secret objects, never in a workload / Job spec.
    needle = sys.argv[3]
    print(" ".join(sorted("%s/%s" % (d["kind"], d["metadata"]["name"]) for d in docs if d["kind"] != "Secret" and needle in yaml.safe_dump(d))) or "none")
elif what == "hooks":
    bad, n = [], 0
    for d in docs:
        a = d["metadata"].get("annotations") or {}
        if d["kind"] != "Job" or "helm.sh/hook" not in a: continue
        if d["metadata"]["name"].startswith("t-"): continue  # the subcharts' hooks are release-prefixed (release "t")
        # `helm test` Jobs (e.g. the SeaweedFS trial, on in values.dev.yaml) are not install/upgrade hooks: they
        # run only on `helm test`, keep their pod so `--logs` and an operator can read it, and are replaced by
        # before-hook-creation on the next test run. The rule below is for install/upgrade hooks.
        if set(t.strip() for t in a["helm.sh/hook"].split(",")) <= {"test", "test-success"}: continue
        n += 1
        pol = set((a.get("helm.sh/hook-delete-policy") or "").split(","))
        if "ttlSecondsAfterFinished" in d["spec"]: bad.append(d["metadata"]["name"] + ": ttlSecondsAfterFinished")
        if pol != {"before-hook-creation", "hook-succeeded"}: bad.append(d["metadata"]["name"] + ": delete policy " + ",".join(sorted(pol)))
    print(n, "|", "; ".join(bad))
elif what == "recover":
    j = obj("Job", "polaris-catalog-recover"); cm = obj("ConfigMap", "polaris-catalog-recover")
    if not j: print("<absent>", "cm" if cm else "nocm"); sys.exit()
    a = j["metadata"]["annotations"]; s = j["spec"]["template"]["spec"]; c = s["containers"][0]
    w = lambda n: int((obj("Job", n) or {"metadata": {"annotations": {"helm.sh/hook-weight": "999"}}})["metadata"]["annotations"]["helm.sh/hook-weight"])
    me = int(a["helm.sh/hook-weight"])
    order = me > w("polaris-catalog-init") and me < w("dbt-build") and me < w("northpeak-marts-init")
    sc, psc = c["securityContext"], s["securityContext"]
    pss = (psc.get("runAsNonRoot") is True and psc.get("seccompProfile", {}).get("type") == "RuntimeDefault"
           and sc.get("allowPrivilegeEscalation") is False and sc.get("capabilities", {}).get("drop") == ["ALL"]
           and sc.get("readOnlyRootFilesystem") is True and s.get("automountServiceAccountToken") is False)
    plain = [e["name"] for e in c["env"] if e["name"] in ("BOOTSTRAP_CREDS", "AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY") and "valueFrom" not in e]
    same = cm and cm["data"]["recover_catalog.py"] == open("charts/sovereign-agentic-os/files/polaris/recover_catalog.py").read()
    print(a["helm.sh/hook"], "order=%s" % order, "pss=%s" % pss, "plain=%s" % (",".join(plain) or "none"),
          "script=%s" % bool(same), "dry=%s" % env(c, "RECOVER_DRY_RUN"), "before=%s" % (env(c, "RECOVER_WRITTEN_BEFORE") or "-"),
          "component=%s" % j["spec"]["template"]["metadata"]["labels"]["app.kubernetes.io/component"],
          "context=%s trigger=%s" % (env(c, "RECOVER_CONTEXT"), env(c, "RECOVER_TRIGGER")))
PY
}

for prof in default "-f values.local.yaml" "-f values.dev.yaml" "-f values.stackit-managed.yaml"; do
  [ "$prof" = default ] && r || r $prof
  set -- $(q polaris)
  holds "[$prof] Polaris persists to Postgres (relational-jdbc)" [ "$1" = relational-jdbc ]
  holds "[$prof] server heap ratio 50 (JAVA_MAX_MEM_RATIO)" [ "$2" = 50 ]
  holds "[$prof] bootstrap admin tool heap ratio 50" [ "$3" = 50 ]
done

r -f values.local.yaml
check "laptop keeps its 768Mi limit (fits heap 50 % + ~300Mi non-heap)" "768Mi" "$(q polaris)"

r --set polaris.persistenceType=in-memory
set -- $(q polaris)
holds "in-memory is still selectable (opt-in)" [ "$1" = in-memory ]
r --set polaris.persistenceType=memory
rc_is "an unknown persistenceType fails the render" 1
check "  saying which are valid" "relational-jdbc or in-memory" "$err"
r --set polaris.jvm.maxRamPercentage=95
rc_is "a heap ratio above 90 fails the render" 1
r --set polaris.jvm.maxRamPercentage=0
rc_is "an explicit 0 is validated, not defaulted to 50" 1
r --set polaris.jvm.maxRamPercentage=60
set -- $(q polaris)
holds "the ratio is a value (60)" [ "$2" = 60 ]

r
check "marts-init ensures the catalog before the table" "ensure-bucket ensure-catalog ensure-table" "$(q marts-init)"
check "  with the same management-API script as polaris-catalog-init" "api/management/v1/catalogs" "$(grep -A200 'name: ensure-catalog' "$T/r.yaml" | head -200)"

ROOT=root-secret-$RANDOM$RANDOM
for prof in default "-f values.local.yaml" "-f values.dev.yaml"; do
  [ "$prof" = default ] && set -- || set -- $prof
  r "$@" --set polaris.local.rootClientSecret=$ROOT --set polaris.purge.enabled=true
  rc_is "[$prof] renders" 0
  holds "[$prof] the rendered manifest is not empty" [ -n "$(grep -m1 'name: polaris-catalog-init' "$T/r.yaml")" ]
  holds "[$prof] the Polaris root secret is rendered only into Secrets (never a plain env value): $(q leak "$ROOT")" [ "$(q leak "$ROOT")" = none ]
  check "[$prof]   catalog-init / marts-init read it by secretKeyRef" "key: POLARIS_BOOTSTRAP_CREDENTIALS" "$(grep -A3 'name: BOOTSTRAP_CREDS' "$T/r.yaml")"
done

for prof in default "-f values.dev.yaml" "-f values.stackit-managed.yaml" "--set postgres.governance.enabled=true --set postgres.governance.adminSecretName=pg-gov-admin --set polaris.purge.enabled=true"; do
  [ "$prof" = default ] && r || r $prof
  res=$(q hooks)
  holds "[$prof] hook Jobs found ($res)" [ "${res%% *}" -ge 4 ]
  holds "[$prof] every hook Job: deleted only on success, no TTL" [ -z "$(printf '%s' "${res#*|}" | tr -d ' ')" ]
  [ -z "$(printf '%s' "${res#*|}" | tr -d ' ')" ] || echo "     ${res#*|}"
done
for prof in default "-f values.local.yaml" "-f values.dev.yaml" "-f values.stackit-managed.yaml"; do
  [ "$prof" = default ] && r || r $prof
  res=$(q recover)
  check "[$prof] catalog recovery runs on install and upgrade" "post-install,post-upgrade " "$res "
  check "[$prof]   after polaris-catalog-init, before dbt-build and marts-init" "order=True" "$res"
  check "[$prof]   restricted pod security" "pss=True" "$res"
  check "[$prof]   credentials only by secretKeyRef" "plain=none" "$res"
  check "[$prof]   the ConfigMap carries files/polaris/recover_catalog.py unchanged" "script=True" "$res"
  check "[$prof]   applies by default, cutoff = catalog createTimestamp" "dry=false before=- component=polaris-recover" "$res"
  check "[$prof]   no live in-memory Polaris (helm template: lookup is empty) -> report only" "context=hook trigger=none" "$res"
done
r --set polaris.catalogRecovery.previousPersistenceType=in-memory
check "in-memory -> relational-jdbc (stated) is the switch: the only release that registers" "trigger=switch" "$(q recover)"
r --set polaris.catalogRecovery.previousPersistenceType=relational-jdbc
check "relational-jdbc -> relational-jdbc (a durable install) is not" "trigger=none" "$(q recover)"
r --set polaris.catalogRecovery.previousPersistenceType=in-memory --set polaris.persistenceType=in-memory
check "in-memory -> in-memory is not" "trigger=none" "$(q recover)"
r --set polaris.catalogRecovery.previousPersistenceType=memory
rc_is "an unknown previousPersistenceType fails the render" 1
r --set polaris.catalogRecovery.writtenBefore=2099-01-01T00:00:00Z
rc_is "a cutoff in the future fails the render (the hook looks only before the catalog existed)" 1
check "  pointing at the operator script for a later cutoff" "polaris-recover-catalog.sh" "$err"
r --set polaris.catalogRecovery.dryRun=true --set polaris.catalogRecovery.writtenBefore=2026-11-28T00:00:00Z
check "dry run and an explicit cutoff are values" "dry=true before=2026-11-28T00:00:00Z" "$(q recover)"
r --set polaris.catalogRecovery.writtenBefore=2026-11-28
rc_is "a cutoff without time and zone fails the render" 1
check "  saying what is expected" "RFC 3339" "$err"
r --set polaris.catalogRecovery.enabled=false
check "disabled: neither the Job nor its ConfigMap renders (the rollback)" "<absent> nocm" "$(q recover)"
r -f values.dev.yaml
check "the pod (component polaris-recover) is admitted by Polaris and object storage" "object-storage-allow-callers polaris-allow-callers" "$(python3 -c "
import yaml
d=[x for x in yaml.safe_load_all(open('$T/r.yaml')) if x]
n=[x for x in d if x['kind']=='NetworkPolicy' and x['metadata']['name'] in ('polaris-allow-callers','object-storage-allow-callers')]
print(' '.join(sorted(x['metadata']['name'] for x in n if 'polaris-recover' in yaml.safe_dump(x))))
")"
# The trigger decision (soa.polarisRecoverTrigger) with a LIVE value: `helm template` has no cluster, so a copy of the
# chart gets a probe template that calls the helper exactly as polaris-recover.yaml does, with the lookup's result as
# an argument.
cp -R "$CHART" "$T/tc"
trig() { # trig <live> <stated> <next>
  printf '%s\n' "{{- \$r := include \"soa.polarisRecoverTrigger\" (dict \"live\" \"$1\" \"stated\" \"$2\" \"next\" \"$3\") | fromJson }}" \
    'apiVersion: v1' 'kind: ConfigMap' 'metadata: { name: trigger-probe }' 'data: { prev: "{{ $r.prev }}", trigger: "{{ $r.trigger }}" }' \
    > "$T/tc/templates/trigger-probe.yaml"
  out=$(helm template t "$T/tc" -n agentic-os --skip-schema-validation --set global.allowChartDefaultSecrets=true -s templates/trigger-probe.yaml 2>"$T/err"); rc=$?; err=$(cat "$T/err")
}
trig in-memory "" relational-jdbc;        check "lookup finds in-memory, no value -> switch" 'trigger: "switch"' "$out"
trig relational-jdbc "" relational-jdbc;  check "lookup finds relational-jdbc -> none" 'trigger: "none"' "$out"
trig relational-jdbc in-memory relational-jdbc; rc_is "lookup relational-jdbc + value in-memory -> the render fails" 1
check "  saying the live value decides" "the live value decides" "$err"
trig in-memory in-memory relational-jdbc; check "lookup and value agree -> used" 'trigger: "switch"' "$out"
trig "" in-memory relational-jdbc;        check "lookup empty + value in-memory -> the value is used (switch)" 'trigger: "switch"' "$out"
trig "" "" relational-jdbc;               check "lookup empty, no value -> none" 'prev: "", trigger: "none"' "$out"
finish polaris-hooks-chart && echo POLARIS_HOOKS_CHART_OK
