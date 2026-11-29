#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Borek Data Ventures UG (haftungsbeschränkt)
#
# AREA:       repo tooling
# FEATURE:    Chart ratchet - the SeaweedFS trial switched off changes nothing in the rendered chart (MinIO -> SeaweedFS,
#             docs/superpowers/specs/2026-11-27-minio-to-seaweedfs-design.md §12)
# USER STORY: As the owner I want proof that the SeaweedFS code in the chart is inert while objectStorage.seaweedfs is off:
#             the render must be the render of the same chart and values with the seaweedfs keys removed entirely, and
#             with the switch on the `minio` Service must stay exactly what it was.
# ARCHITECTURE:
#   - Copies the chart (with its subchart tarballs) to a temp dir and removes the `objectStorage.seaweedfs` block from its
#     values.yaml and from each overlay (a text cut of that one indented block, so nothing else is re-serialised).
#   - Per value set (chart defaults, values.local.yaml, values.dev.yaml, values.stackit-managed.yaml): renders both
#     with `helm template`, and requires the same (kind, namespace, name) set, every non-Secret object byte-identical
#     after masking `checksum/*` annotation values (they hash per-render random Secrets), and Secrets with the same keys
#     (their values are randAlphaNum per render).
#   - Positive twin: values.dev.yaml with the switch and the trial on renders Deployment `seaweedfs`, Service
#     `object-store` and the trial Jobs, and the `minio` Service and Deployment are byte-identical to the switch-off render.
#   - Needs helm, PyYAML and the subcharts (`helm dependency build`). Without them: a loud skip locally, a failure in CI.
#   Usage: python3 scripts/check-seaweedfs-flag-off.py
import os
import re
import shutil
import subprocess
import sys
import tempfile

TAG = "check-seaweedfs-flag-off"
ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
CHART = os.path.join(ROOT, "charts", "sovereign-agentic-os")
CI = bool(os.environ.get("CI"))


def skip(msg):
    if CI:
        print(f"{TAG}: FAIL - {msg}", file=sys.stderr)
        sys.exit(1)
    print(f"{TAG}: SKIPPED - {msg}")
    sys.exit(0)


try:
    import yaml
except ImportError:
    skip("PyYAML not installed")
if shutil.which("helm") is None:
    skip("helm not on PATH")
if not any(f.endswith(".tgz") for f in os.listdir(os.path.join(CHART, "charts")) if os.path.isdir(os.path.join(CHART, "charts"))):
    skip("no subchart .tgz (run `helm dependency build charts/sovereign-agentic-os`)")


def strip_seaweedfs(text):
    """Remove the `seaweedfs:` mapping that sits directly under top-level `objectStorage:` (indent 2), and its body."""
    out, in_os, cutting, removed = [], False, False, 0
    for line in text.splitlines(keepends=True):
        bare = line.rstrip("\n")
        indent = len(bare) - len(bare.lstrip(" "))
        if cutting:
            if bare.strip() == "" or indent > 2:
                removed += 1
                continue
            cutting = False
        if re.match(r"^[A-Za-z_]", bare):
            in_os = bare.startswith("objectStorage:")
        if in_os and re.match(r"^  seaweedfs:\s*(#.*)?$", bare):
            cutting, removed = True, removed + 1
            continue
        out.append(line)
    return "".join(out), removed


def render(chart, args):
    r = subprocess.run(["helm", "template", "agentic-os", chart, "-n", "agentic-os", "--skip-schema-validation",
                        "--set", "global.allowChartDefaultSecrets=true", *args],
                       capture_output=True, text=True)
    if r.returncode != 0:
        print(r.stderr[-2000:], file=sys.stderr)
        raise SystemExit(f"{TAG}: helm template failed for {chart} {args}")
    objs = {}
    for text in re.split(r"^---\s*$", r.stdout, flags=re.M):
        d = yaml.safe_load(text)
        if not isinstance(d, dict) or "kind" not in d:
            continue
        key = f"{d['kind']}/{(d.get('metadata') or {}).get('namespace', '')}/{(d.get('metadata') or {}).get('name', '')}"
        body = re.sub(r"^# Source: .*$", "", text, flags=re.M)
        body = re.sub(r"^(\s+checksum/[\w.-]+:\s*).*$", r"\1<masked>", body, flags=re.M).strip()
        objs[key] = (body, d)
    return objs


problems = []
tmp = tempfile.mkdtemp(prefix="seaweedfs-flag-off-")
try:
    stripped_chart = os.path.join(tmp, "chart")
    shutil.copytree(CHART, stripped_chart, symlinks=True)
    vpath = os.path.join(stripped_chart, "values.yaml")
    text, n = strip_seaweedfs(open(vpath).read())
    if n == 0:
        problems.append("chart values.yaml has no objectStorage.seaweedfs block to strip (the check would prove nothing)")
    open(vpath, "w").write(text)

    overlays = {"chart defaults": None, "local": "values.local.yaml", "dev": "values.dev.yaml", "stackit": "values.stackit-managed.yaml"}
    for label, ov in overlays.items():
        a_args, b_args = [], []
        if ov:
            a_args = ["-f", os.path.join(ROOT, ov)]
            if label == "dev":
                # values.dev.yaml turns the trial ON (owner, 2026-11-29); this case proves the switch
                # is inert when OFF, so force it off here. The positive twin below uses the committed
                # dev values as they are.
                a_args += ["--set", "objectStorage.seaweedfs.enabled=false", "--set", "objectStorage.seaweedfs.trial.enabled=false"]
            stext, _ = strip_seaweedfs(open(os.path.join(ROOT, ov)).read())
            sp = os.path.join(tmp, f"stripped-{ov}")
            open(sp, "w").write(stext)
            b_args = ["-f", sp]
        a = render(CHART, a_args)
        b = render(stripped_chart, b_args)
        if set(a) != set(b):
            problems.append(f"[{label}] object sets differ: only with the keys {sorted(set(a) - set(b))}, only without {sorted(set(b) - set(a))}")
        for k in sorted(set(a) & set(b)):
            (ta, da), (tb, db) = a[k], b[k]
            if da["kind"] == "Secret":
                keys = lambda d: sorted({**(d.get("data") or {}), **(d.get("stringData") or {})})
                if keys(da) != keys(db):
                    problems.append(f"[{label}] {k}: Secret keys differ")
            elif ta != tb:
                problems.append(f"[{label}] {k} is not identical with the switch off")
        print(f"{TAG}: [{label}] {len(a)} objects compared with the seaweedfs keys removed")

    dev = ["-f", os.path.join(ROOT, "values.dev.yaml"), "-f", os.path.join(ROOT, "values.dev.m2i4.yaml")]
    off = render(CHART, dev + ["--set", "objectStorage.seaweedfs.enabled=false",
                         "--set", "objectStorage.seaweedfs.trial.enabled=false"])
    on = render(CHART, dev)  # the committed dev values (m2i.4 overlay): switch and trial ON
    for need in ("Deployment/agentic-os/seaweedfs", "Service/agentic-os/object-store", "Job/agentic-os/seaweedfs-trial",
                 "NetworkPolicy/agentic-os/seaweedfs-allow-callers"):
        if need not in on:
            problems.append(f"positive twin: {need} is not rendered with the switch on")
    # Helm's toString renders a large integer value as 3e+06; a numeric env var must stay an integer
    # (the trial's PYICEBERG_ROWS failed on dev, 2026-11-29).
    import re as _re
    for k, (text, _d) in on.items():
        if "seaweedfs" in k:
            for m in _re.finditer(r'value:\s*"?([0-9.]+e\+[0-9]+)"?', text):
                problems.append(f"positive twin: {k} renders a number in exponent notation ({m.group(1)}); pipe it through int64")
    for keep in ("Service/agentic-os/minio", "Deployment/agentic-os/minio"):
        if keep not in off or keep not in on or off[keep][0] != on[keep][0]:
            problems.append(f"positive twin: {keep} changes when the SeaweedFS switch is on (MinIO must stay the live store)")
finally:
    shutil.rmtree(tmp, ignore_errors=True)

if problems:
    print(f"{TAG}: FAIL", file=sys.stderr)
    for p in problems:
        print(f"  - {p}", file=sys.stderr)
    sys.exit(1)
print(f"{TAG}: ok - with objectStorage.seaweedfs off the render equals the render without the seaweedfs keys; with it on, MinIO's Service and Deployment are unchanged")
