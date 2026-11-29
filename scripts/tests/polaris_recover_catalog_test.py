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
#   - Run: python3 -m unittest scripts/tests/polaris_recover_catalog_test.py
import importlib.util
import os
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
        self.assertEqual(counts, {"registered": 0, "present": 2, "skipped": 0, "failed": 0})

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
        self.assertTrue(all(d["reason"].startswith("ambiguous: 2 dirs map to sales.raw_orders") for d in decisions))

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
        self.assertEqual(counts, {"registered": 2, "present": 1, "skipped": 0, "failed": 0})
        self.assertIn("NAMESPACE would create platform", lines)

    def test_idempotent(self):
        p = FakePolaris(registered={("sales", "kept")}, namespaces={"sales", "personal_u1"})
        _, first, _ = run(self.DIRS, p)
        self.assertEqual(first["registered"], 2)
        n = len(p.calls)
        _, second, _ = run(self.DIRS, p)
        self.assertEqual(second, {"registered": 0, "present": 3, "skipped": 0, "failed": 0})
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


if __name__ == "__main__":
    unittest.main()
