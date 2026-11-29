#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Borek Data Ventures UG (haftungsbeschränkt)
#
# FEATURE:    Unit tests of the Polaris catalog recovery logic (charts/sovereign-agentic-os/files/polaris/recover_catalog.py).
# USER STORY: As an operator I want proof that the recovery maps dirs to table names correctly, skips (never guesses)
#             dirs without metadata, duplicate names, inconsistent metadata and tables written after the cutoff, is
#             idempotent, and never touches a table that is already registered.
# ARCHITECTURE:
#   - stdlib unittest; the module is imported by path (boto3 is imported only inside main(), so it is not needed).
#   - A fake Polaris records every call; the assertions are on those calls, not on printed text alone.
#   - main() runs end to end against an in-memory fake S3 (boto3 replaced in sys.modules) and a fake Polaris, to prove
#     the hook's trigger and one-shot marker (review F1) and the hook's cutoff bound (F2).
#   - Run: python3 -m unittest scripts/tests/polaris_recover_catalog_test.py
import contextlib
import datetime
import importlib.util
import io
import json
import os
import sys
import types
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.join(HERE, "..", "..", "charts", "sovereign-agentic-os", "files", "polaris", "recover_catalog.py")
spec = importlib.util.spec_from_file_location("recover_catalog", SRC)
rc = importlib.util.module_from_spec(spec)
spec.loader.exec_module(rc)

U = "0123456789abcdef0123456789abcdef"
CUT = 1_000_000  # ms
BASE = "s3://lakehouse/wh"


class FakePolaris:
    def __init__(self, registered=(), namespaces=()):
        self.registered = set(registered)
        self.namespaces = set(namespaces)
        self.calls = []

    def create_namespace(self, ns):
        self.calls.append(("create_namespace", ns))
        code = 409 if ns in self.namespaces else 200
        self.namespaces.add(ns)
        return True, code, ""

    def register(self, ns, name, location):
        self.calls.append(("register", ns, name, location))
        if (ns, name) in self.registered:
            return 409, "AlreadyExists"
        self.registered.add((ns, name))
        return 200, ""


def run(dirs, polaris, dry_run=False, cutoff=CUT):
    decisions = rc.plan(dirs, set(polaris.registered), cutoff)
    lines = []
    counts = rc.execute(decisions, polaris, BASE, set(polaris.namespaces), dry_run, say=lines.append)
    return decisions, counts, lines


class NameMapping(unittest.TestCase):
    def test_trino_dir_drops_the_uuid_suffix(self):
        self.assertEqual(rc.table_name(f"raw_orders-{U}"), "raw_orders")

    def test_pyiceberg_dir_is_the_name(self):
        self.assertEqual(rc.table_name("bronze_sales"), "bronze_sales")

    def test_only_a_32_hex_suffix_is_stripped(self):
        self.assertEqual(rc.table_name("orders-2024"), "orders-2024")
        self.assertEqual(rc.table_name(f"orders-{U.upper()}"), f"orders-{U.upper()}")
        self.assertEqual(rc.table_name(f"a-b-{U}"), "a-b")

    def test_base_location(self):
        self.assertEqual(rc.split_base("s3://lakehouse/wh"), ("lakehouse", "wh/"))
        self.assertEqual(rc.split_base("s3://lakehouse/wh/"), ("lakehouse", "wh/"))
        with self.assertRaises(ValueError):
            rc.split_base("file:///wh")

    def test_cutoff_needs_a_timezone(self):
        self.assertEqual(rc.parse_cutoff("1970-01-01T00:16:40Z"), CUT)
        with self.assertRaises(ValueError):
            rc.parse_cutoff("2026-11-28T00:00:00")


class Plan(unittest.TestCase):
    def test_registers_lost_table_at_newest_metadata(self):
        dirs = {("personal_u1", f"sales-{U}"): [("00000-a.metadata.json", 10), ("00001-b.metadata.json", 20)]}
        p = FakePolaris(namespaces={"personal_u1"})
        _, counts, _ = run(dirs, p)
        self.assertEqual(counts["registered"], 1)
        self.assertEqual(p.calls, [("register", "personal_u1", "sales",
                                    f"s3://lakehouse/wh/personal_u1/sales-{U}/metadata/00001-b.metadata.json")])

    def test_missing_namespace_is_created_first(self):
        dirs = {("platform", "kpis"): [("00000-a.metadata.json", 10)]}
        p = FakePolaris()
        run(dirs, p)
        self.assertEqual([c[0] for c in p.calls], ["create_namespace", "register"])

    def test_registered_table_is_never_touched(self):
        # Even when its dir has newer metadata than the catalog points at, and even with a stray sibling dir.
        dirs = {("sales", f"orders-{U}"): [("00005-x.metadata.json", 50)],
                ("sales", "orders"): [("00000-y.metadata.json", 5)]}
        p = FakePolaris(registered={("sales", "orders")}, namespaces={"sales"})
        decisions, counts, _ = run(dirs, p)
        self.assertEqual(p.calls, [])
        self.assertEqual({d["action"] for d in decisions}, {"present"})
        self.assertEqual(counts, {"registered": 0, "present": 2, "shadowed": 0, "skipped": 0, "failed": 0})

    def test_no_metadata_is_skipped(self):
        dirs = {("sales", "half_written"): []}
        p = FakePolaris(namespaces={"sales"})
        decisions, counts, _ = run(dirs, p)
        self.assertEqual(p.calls, [])
        self.assertTrue(decisions[0]["reason"].startswith("no-metadata"))
        self.assertEqual(counts["skipped"], 1)

    def test_duplicate_names_are_skipped_not_guessed(self):
        a, b = U, "f" * 32
        dirs = {("sales", f"raw_orders-{a}"): [("00000-a.metadata.json", 10)],
                ("sales", f"raw_orders-{b}"): [("00003-b.metadata.json", 99)]}
        p = FakePolaris(namespaces={"sales"})
        decisions, counts, _ = run(dirs, p)
        self.assertEqual(p.calls, [])
        self.assertEqual(counts["skipped"], 2)
        self.assertTrue(all(d["reason"].startswith("ambiguous: 2 dirs with metadata map to sales.raw_orders") for d in decisions))

    def test_suffixed_and_plain_dir_with_the_same_name_are_ambiguous(self):
        dirs = {("sales", f"raw_orders-{U}"): [("00000-a.metadata.json", 10)],
                ("sales", "raw_orders"): [("00000-b.metadata.json", 11)]}
        p = FakePolaris(namespaces={"sales"})
        _, counts, _ = run(dirs, p)
        self.assertEqual((p.calls, counts["skipped"]), ([], 2))

    def test_same_dir_name_in_two_namespaces_is_not_a_duplicate(self):
        dirs = {("a", "t"): [("00000-a.metadata.json", 10)], ("b", "t"): [("00000-b.metadata.json", 10)]}
        p = FakePolaris(namespaces={"a", "b"})
        _, counts, _ = run(dirs, p)
        self.assertEqual(counts["registered"], 2)

    def test_written_after_the_cutoff_is_skipped(self):
        # A table dropped from THIS catalog (drop without purge keeps its files) must not come back.
        dirs = {("sales", "dropped"): [("00000-a.metadata.json", CUT)], ("sales", "lost"): [("00000-b.metadata.json", CUT - 1)]}
        p = FakePolaris(namespaces={"sales"})
        decisions, counts, _ = run(dirs, p)
        self.assertEqual([c[2] for c in p.calls], ["lost"])
        dropped = next(d for d in decisions if d["table"] == "dropped")
        self.assertTrue(dropped["reason"].startswith("after-cutoff"))

    def test_newest_by_mtime_must_be_the_highest_version(self):
        dirs = {("sales", "t"): [("00002-a.metadata.json", 10), ("00001-b.metadata.json", 20)]}
        p = FakePolaris(namespaces={"sales"})
        decisions, _, _ = run(dirs, p)
        self.assertEqual(p.calls, [])
        self.assertTrue(decisions[0]["reason"].startswith("inconsistent-metadata"))

    def test_an_mtime_tie_is_skipped(self):
        dirs = {("sales", "t"): [("x.metadata.json", 20), ("y.metadata.json", 20)]}
        p = FakePolaris(namespaces={"sales"})
        decisions, _, _ = run(dirs, p)
        self.assertEqual((p.calls, decisions[0]["action"]), ([], "skip"))


class Execute(unittest.TestCase):
    DIRS = {("personal_u1", f"sales-{U}"): [("00000-a.metadata.json", 10)],
            ("platform", "kpis"): [("00000-a.metadata.json", 10)],
            ("sales", "kept"): [("00000-a.metadata.json", 10)]}

    def test_dry_run_writes_nothing(self):
        p = FakePolaris(registered={("sales", "kept")}, namespaces={"sales", "personal_u1"})
        _, counts, lines = run(self.DIRS, p, dry_run=True)
        self.assertEqual(p.calls, [])
        self.assertEqual(counts, {"registered": 2, "present": 1, "shadowed": 0, "skipped": 0, "failed": 0})
        self.assertIn("NAMESPACE would create platform", lines)

    def test_idempotent(self):
        p = FakePolaris(registered={("sales", "kept")}, namespaces={"sales", "personal_u1"})
        _, first, _ = run(self.DIRS, p)
        self.assertEqual(first["registered"], 2)
        n = len(p.calls)
        _, second, _ = run(self.DIRS, p)
        self.assertEqual(second, {"registered": 0, "present": 3, "shadowed": 0, "skipped": 0, "failed": 0})
        self.assertEqual(len(p.calls), n)

    def test_a_race_409_counts_as_present_not_failed(self):
        dirs = {("sales", "t"): [("00000-a.metadata.json", 10)]}
        p = FakePolaris(namespaces={"sales"})
        decisions = rc.plan(dirs, set(), CUT)
        p.registered.add(("sales", "t"))  # registered by someone else after the listing
        counts = rc.execute(decisions, p, BASE, {"sales"}, False, say=lambda _l: None)
        self.assertEqual((counts["present"], counts["failed"]), (1, 0))

    def test_a_failed_register_is_counted(self):
        class Refusing(FakePolaris):
            def register(self, ns, name, location):
                self.calls.append(("register", ns, name, location))
                return 403, "forbidden"
        p = Refusing(namespaces={"sales"})
        _, counts, lines = run({("sales", "t"): [("00000-a.metadata.json", 10)]}, p)
        self.assertEqual(counts["failed"], 1)
        self.assertTrue(any(line.startswith("FAILED") for line in lines))


class Credentials(unittest.TestCase):
    def test_parses_the_chart_secret_format(self):
        self.assertEqual(rc.credentials({"BOOTSTRAP_CREDS": "default-realm,root,s3cr3t"}), ("default-realm", "root", "s3cr3t"))

    def test_refuses_a_malformed_value_without_echoing_it(self):
        with self.assertRaises(RuntimeError) as e:
            rc.credentials({"BOOTSTRAP_CREDS": "root:s3cr3t"})
        self.assertNotIn("s3cr3t", str(e.exception))


class Review(unittest.TestCase):
    def test_f3_a_tie_on_the_highest_version_is_skipped_never_picked_by_mtime(self):
        dirs = {("sales", "t"): [("00001-a.metadata.json", 10), ("00002-b.metadata.json", 20), ("00002-c.metadata.json", 30)]}
        p = FakePolaris(namespaces={"sales"})
        decisions, _, _ = run(dirs, p)
        self.assertEqual(p.calls, [])
        self.assertTrue(decisions[0]["reason"].startswith("inconsistent-metadata: more than one metadata file has the highest version 2"))

    def test_f4_a_sibling_without_metadata_does_not_make_a_name_ambiguous(self):
        dirs = {("sales", f"raw_orders-{U}"): [("00000-a.metadata.json", 10)], ("sales", "raw_orders"): []}
        p = FakePolaris(namespaces={"sales"})
        decisions, counts, _ = run(dirs, p)
        self.assertEqual([c[:3] for c in p.calls], [("register", "sales", "raw_orders")])
        self.assertEqual((counts["registered"], counts["skipped"]), (1, 1))
        self.assertTrue(next(d for d in decisions if d["dir"] == "raw_orders")["reason"].startswith("no-metadata"))

    def test_f5_two_generations_in_one_dir_have_their_own_reason(self):
        dirs = {("sales", "t"): [("00000-a.metadata.json", 10), ("00001-a.metadata.json", 20), ("00000-b.metadata.json", 30)]}
        p = FakePolaris(namespaces={"sales"})
        decisions, _, _ = run(dirs, p)
        self.assertEqual(p.calls, [])
        self.assertTrue(decisions[0]["reason"].startswith("two-generations"))

    def test_f7_a_pre_cutoff_dir_the_registered_table_does_not_use_is_shadowed(self):
        dirs = {("sales", "orders"): [("00000-a.metadata.json", 10)],
                ("sales", f"orders-{U}"): [("00003-b.metadata.json", 20)],
                ("sales", f"orders-{'f' * 32}"): [("00000-c.metadata.json", CUT + 5)]}
        p = FakePolaris(registered={("sales", "orders")}, namespaces={"sales"})
        decisions = rc.plan(dirs, {("sales", "orders")}, CUT, {("sales", "orders"): "orders"})
        by_dir = {d["dir"]: d["action"] for d in decisions}
        self.assertEqual(by_dir, {"orders": "present", f"orders-{U}": "shadowed", f"orders-{'f' * 32}": "present"})
        counts = rc.execute(decisions, p, BASE, {"sales"}, False, say=lambda _l: None)
        self.assertEqual((p.calls, counts["shadowed"], counts["present"]), ([], 1, 2))

    def test_dir_of(self):
        self.assertEqual(rc.dir_of(f"{BASE}/sales/t-{U}/metadata/00001-x.metadata.json", BASE), ("sales", f"t-{U}"))
        self.assertIsNone(rc.dir_of("s3://other/x/metadata/a.metadata.json", BASE))


class Decide(unittest.TestCase):
    def test_hook_registers_only_on_the_switch_or_a_pending_marker(self):
        self.assertEqual(rc.decide("hook", "switch", None, False), "apply")
        self.assertEqual(rc.decide("hook", "none", "pending", False), "apply")   # a failed switch release, retried
        self.assertEqual(rc.decide("hook", "none", None, False), "report")       # fresh / durable / lost metastore
        self.assertEqual(rc.decide("hook", "switch", "done", False), "done")     # one-shot
        self.assertEqual(rc.decide("hook", "none", "done", False), "done")
        self.assertEqual(rc.decide("hook", "switch", None, True), "report")      # dryRun value

    def test_operator_follows_its_flag_and_ignores_the_marker(self):
        self.assertEqual(rc.decide("operator", "none", "done", False), "apply")
        self.assertEqual(rc.decide("operator", "none", None, True), "report")

    def test_an_unknown_context_is_refused(self):
        with self.assertRaises(RuntimeError):
            rc.decide("", "switch", None, False)

    def test_f2_the_hook_cutoff_may_not_pass_the_catalog_creation_or_now(self):
        rc.check_cutoff("hook", 100, 100, 200)
        with self.assertRaises(RuntimeError):
            rc.check_cutoff("hook", 101, 100, 200)
        with self.assertRaises(RuntimeError):
            rc.check_cutoff("hook", 150, 300, 120)
        rc.check_cutoff("operator", 10 ** 15, 100, 200)  # operator: one-time decision, allowed


# ---- main() end to end, with fakes for boto3 and Polaris ---------------------------------------------------------

class FakeS3:
    def __init__(self, objects):
        self.objects = dict(objects)  # key -> (bytes, mtime ms)
        self.puts = []

    def get_paginator(self, _name):
        outer = self

        class P:
            def paginate(self, Bucket, Prefix, Delimiter=None):
                keys = sorted(k for k in outer.objects if k.startswith(Prefix))
                if Delimiter:
                    cps = sorted({Prefix + k[len(Prefix):].split("/")[0] + "/" for k in keys if "/" in k[len(Prefix):]})
                    yield {"CommonPrefixes": [{"Prefix": c} for c in cps]}
                else:
                    yield {"Contents": [{"Key": k, "LastModified": datetime.datetime.fromtimestamp(
                        outer.objects[k][1] / 1000, datetime.timezone.utc)} for k in keys]}
        return P()

    def get_object(self, Bucket, Key):
        if Key not in self.objects:
            e = Exception("NoSuchKey")
            e.response = {"Error": {"Code": "NoSuchKey"}}
            raise e
        return {"Body": io.BytesIO(self.objects[Key][0])}

    def put_object(self, Bucket, Key, Body, ContentType=None):
        self.puts.append((Key, json.loads(Body)["status"]))
        self.objects[Key] = (Body, 0)


STATE = {}


class MainPolaris:
    """Stands in for rc.Polaris inside main(); the catalog state lives in STATE."""
    def __init__(self, *a, **k):
        self.calls = []
        STATE["polaris"] = self

    def catalog_created_ms(self):
        return CUT

    def namespaces(self):
        return set(STATE["namespaces"])

    def tables(self, ns):
        return {t for t in STATE["registered"] if t[0] == ns}

    load_status = 200

    def metadata_location(self, ns, name):
        if self.load_status != 200:
            return self.load_status, None
        return 200, f"{BASE}/{ns}/{name}/metadata/00000-a.metadata.json"

    def register(self, ns, name, location):
        STATE["registered"].add((ns, name))
        self.calls.append(("register", ns, name, location))
        return 200, ""

    def create_namespace(self, ns):
        STATE["namespaces"].add(ns)
        self.calls.append(("create_namespace", ns))
        return True, 200, ""


class Main(unittest.TestCase):
    def setUp(self):
        self.s3 = FakeS3({
            f"wh/personal_u1/sales-{U}/metadata/00000-a.metadata.json": (b"{}", 10),
            f"wh/personal_u1/sales-{U}/metadata/00001-b.metadata.json": (b"{}", 20),
            "wh/platform/kpis/metadata/00000-a.metadata.json": (b"{}", 30),
        })
        boto3 = types.ModuleType("boto3")
        boto3.client = lambda *a, **k: self.s3
        botocore = types.ModuleType("botocore")
        cfg = types.ModuleType("botocore.config")
        cfg.Config = lambda **k: None
        self._saved = {m: sys.modules.get(m) for m in ("boto3", "botocore", "botocore.config")}
        sys.modules.update({"boto3": boto3, "botocore": botocore, "botocore.config": cfg})
        self._polaris = rc.Polaris
        rc.Polaris = MainPolaris
        STATE.clear()
        STATE.update(registered=set(), namespaces=set())

    def tearDown(self):
        rc.Polaris = self._polaris
        for m, v in self._saved.items():
            if v is None:
                sys.modules.pop(m, None)
            else:
                sys.modules[m] = v

    def main(self, **env):
        base = {"RECOVER_CONTEXT": "hook", "RECOVER_TRIGGER": "none", "BASE_LOCATION": BASE, "CATALOG": "lakehouse",
                "BOOTSTRAP_CREDS": "default-realm,root,s3cr3t", "S3_ENDPOINT": "http://minio:9000"}
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            code = rc.main({**base, **env})
        out = buf.getvalue()
        self.assertNotIn("s3cr3t", out)
        return code, out

    def registers(self):
        return [c for c in STATE["polaris"].calls if c[0] == "register"]

    def test_f1_without_the_switch_the_hook_only_reports(self):
        # A fresh or durable install, or a lost metastore under a fresh Postgres: report and point at the script.
        code, out = self.main()
        self.assertEqual(code, 0)
        self.assertEqual((self.registers(), self.s3.puts), ([], []))
        self.assertIn("SUMMARY would-register=2", out)
        self.assertIn("NOTICE:", out)
        self.assertIn("scripts/ops/polaris-recover-catalog.sh", out)

    def test_f1_the_switch_registers_once_then_the_marker_ends_it(self):
        code, _ = self.main(RECOVER_TRIGGER="switch")
        self.assertEqual(code, 0)
        self.assertEqual(len(self.registers()), 2)
        statuses = [st for _, st in self.s3.puts]
        self.assertEqual((statuses[0], statuses[-1], set(statuses[1:-1])), ("pending", "done", {"pending"}))
        self.assertEqual(self.s3.puts[0][0], f"_polaris-catalog-recovery/lakehouse-{CUT}.json")
        first = json.loads(self.s3.objects[rc.marker_key("lakehouse", CUT)][0])
        self.assertEqual(sorted((e["table"], e["state"]) for e in first["entries"]), [("kpis", "registered"), ("sales", "registered")])
        # A recovered table is dropped later (without purge, its files stay): no later run may bring it back.
        STATE["registered"].discard(("platform", "kpis"))
        for trigger in ("switch", "none"):
            code, out = self.main(RECOVER_TRIGGER=trigger)
            self.assertEqual(code, 0)
            self.assertIn("SUMMARY done", out)
            self.assertEqual(self.registers(), [])
        self.assertNotIn(("platform", "kpis"), STATE["registered"])

    def pending(self, entries):
        self.s3.objects[rc.marker_key("lakehouse", CUT)] = (json.dumps({"status": "pending", "entries": entries}).encode(), 0)

    SALES = {"namespace": "personal_u1", "table": "sales", "dir": f"sales-{U}", "metadata": "00001-b.metadata.json"}
    KPIS = {"namespace": "platform", "table": "kpis", "dir": "kpis", "metadata": "00000-a.metadata.json"}

    def test_r1_a_pending_marker_resumes_only_its_stored_plan(self):
        # The partial run registered sales; sales was dropped since; kpis failed. A new lost-looking dir appeared.
        self.pending([{**self.SALES, "state": "registered"}, {**self.KPIS, "state": "failed"}])
        self.s3.objects["wh/sales/newcomer/metadata/00000-a.metadata.json"] = (b"{}", 5)
        code, out = self.main(RECOVER_TRIGGER="none")
        self.assertEqual(code, 0)
        self.assertEqual([c[1:3] for c in self.registers()], [("platform", "kpis")])
        self.assertIn("dropped-since", out)                       # sales stays dropped
        self.assertNotIn(("sales", "newcomer"), STATE["registered"])  # never re-planned
        self.assertEqual(self.s3.puts[-1][1], "done")

    def test_r1_resume_skips_an_entry_whose_dir_changed(self):
        self.pending([{**self.SALES, "metadata": "00000-a.metadata.json", "state": "planned"}])
        code, out = self.main(RECOVER_TRIGGER="none")
        self.assertEqual((code, self.registers()), (0, []))
        self.assertIn("changed-since-plan", out)

    def test_r1_resume_leaves_a_table_registered_meanwhile_alone(self):
        STATE["registered"].add(("platform", "kpis"))
        STATE["namespaces"].add("platform")
        self.pending([{**self.KPIS, "state": "planned"}])
        code, out = self.main(RECOVER_TRIGGER="none")
        self.assertEqual((code, self.registers()), (0, []))

    def test_r1_a_pending_marker_without_a_plan_never_registers(self):
        self.s3.objects[rc.marker_key("lakehouse", CUT)] = (json.dumps({"status": "pending"}).encode(), 0)
        code, out = self.main(RECOVER_TRIGGER="none")            # report path: WARN, exit 0
        self.assertEqual((code, self.registers(), self.s3.puts), (0, [], []))
        self.assertIn("--mark-done", out)
        with self.assertRaises(RuntimeError):                     # an apply path fails closed
            self.main(RECOVER_TRIGGER="switch")

    def test_r1_mark_done_previews_then_closes_a_stuck_pending_marker(self):
        self.pending([{**self.KPIS, "state": "failed"}])
        code, out = self.main(RECOVER_CONTEXT="operator", RECOVER_MARK_DONE="true")
        self.assertEqual((code, self.s3.puts), (0, []))
        self.assertIn("MARK-DONE would write", out)
        self.assertIn("1 stored entr(y/ies) not registered", out)
        code, out = self.main(RECOVER_CONTEXT="operator", RECOVER_MARK_DONE="true", RECOVER_DRY_RUN="false")
        self.assertEqual((code, self.s3.puts[-1][1]), (0, "done"))
        STATE.pop("polaris", None)
        code, out = self.main(RECOVER_TRIGGER="switch")
        self.assertIn("SUMMARY done", out)
        self.assertEqual(self.registers(), [])

    def test_r1_mark_done_is_operator_only(self):
        code, out = self.main(RECOVER_MARK_DONE="true")  # hook, report path: refused as a WARN, nothing written
        self.assertEqual((code, self.s3.puts), (0, []))
        self.assertIn("operator action", out)

    def test_r2_a_broken_registered_table_is_a_warning_in_every_mode(self):
        STATE["registered"].add(("personal_u1", "sales"))
        STATE["namespaces"].add("personal_u1")
        self.s3.objects["wh/personal_u1/sales/metadata/00000-z.metadata.json"] = (b"{}", 5)  # a second dir of that name
        MainPolaris.load_status = 500
        try:
            code, out = self.main()
            self.assertEqual(code, 0)
            self.assertIn("WARN     SHADOW-UNKNOWN personal_u1.sales: loadTable HTTP 500", out)
            code, out = self.main(RECOVER_TRIGGER="switch")
            self.assertEqual(code, 0)
            self.assertIn("SHADOW-UNKNOWN", out)
        finally:
            MainPolaris.load_status = 200

    def test_r2_a_scan_error_never_fails_a_report_but_fails_an_apply(self):
        def boom(*a, **k):
            raise OSError("S3 unreachable")
        self.s3.get_paginator = boom
        code, out = self.main()
        self.assertEqual(code, 0)
        self.assertIn("WARN     the report is incomplete: OSError: S3 unreachable", out)
        code, out = self.main(RECOVER_CONTEXT="operator")          # operator dry run: also a report
        self.assertEqual(code, 0)
        with self.assertRaises(OSError):
            self.main(RECOVER_TRIGGER="switch")
        with self.assertRaises(OSError):
            self.main(RECOVER_CONTEXT="operator", RECOVER_DRY_RUN="false")

    def test_r2_polaris_unreachable_does_not_fail_a_report(self):
        orig = MainPolaris.catalog_created_ms
        MainPolaris.catalog_created_ms = lambda self: (_ for _ in ()).throw(RuntimeError("read catalog: HTTP 503"))
        try:
            code, out = self.main()
            self.assertEqual(code, 0)
            self.assertIn("WARN", out)
            with self.assertRaises(RuntimeError):
                self.main(RECOVER_TRIGGER="switch")
        finally:
            MainPolaris.catalog_created_ms = orig

    def test_f1_a_failed_register_leaves_the_marker_pending(self):
        def refuse(ns, name, location):
            STATE["polaris"].calls.append(("register", ns, name, location))
            return 403, "forbidden"
        orig = MainPolaris.register
        MainPolaris.register = lambda self, ns, name, location: refuse(ns, name, location)
        try:
            code, out = self.main(RECOVER_TRIGGER="switch")
        finally:
            MainPolaris.register = orig
        self.assertEqual(code, 1)
        self.assertEqual({st for _, st in self.s3.puts}, {"pending"})
        m = json.loads(self.s3.objects[rc.marker_key("lakehouse", CUT)][0])
        self.assertEqual({e["state"] for e in m["entries"]}, {"failed"})

    def test_f1_a_dry_run_on_the_switch_writes_no_marker(self):
        code, _ = self.main(RECOVER_TRIGGER="switch", RECOVER_DRY_RUN="true")
        self.assertEqual((code, self.registers(), self.s3.puts), (0, [], []))

    def test_f2_the_hook_refuses_a_cutoff_after_the_catalog_was_created(self):
        with self.assertRaises(RuntimeError):
            self.main(RECOVER_TRIGGER="switch", RECOVER_WRITTEN_BEFORE="2030-01-01T00:00:00Z")
        self.assertEqual(self.s3.puts, [])

    def test_operator_may_use_a_later_cutoff_and_never_touches_the_marker(self):
        self.s3.objects[rc.marker_key("lakehouse", CUT)] = (json.dumps({"status": "done"}).encode(), 0)
        self.s3.objects["wh/sales/late/metadata/00000-a.metadata.json"] = (b"{}", CUT + 10)
        code, _ = self.main(RECOVER_CONTEXT="operator", RECOVER_DRY_RUN="false",
                            RECOVER_WRITTEN_BEFORE="2030-01-01T00:00:00Z")
        self.assertEqual(code, 0)
        self.assertEqual(sorted(c[2] for c in self.registers()), ["kpis", "late", "sales"])
        self.assertEqual(self.s3.puts, [])

    def test_operator_defaults_to_a_dry_run(self):
        code, out = self.main(RECOVER_CONTEXT="operator")
        self.assertEqual((code, self.registers()), (0, []))
        self.assertIn("DRY RUN", out)

    def test_the_marker_prefix_is_never_scanned_as_a_namespace(self):
        self.s3.objects["wh/_polaris-catalog-recovery/x/metadata/00000-a.metadata.json"] = (b"{}", 10)
        _, out = self.main()
        self.assertNotIn("_polaris-catalog-recovery.x", out)


if __name__ == "__main__":
    unittest.main()
