"""Tests for intermediary.py. Run: python -B -m unittest scripts/adr-intermediary/test_intermediary.py"""

import io
import re
import shutil
import sys
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import intermediary as im  # noqa: E402

CYCLE = "EVALUATE_ITERATE_RERELEASE_CYCLE_v3"
# A repo without the board's code (scripts/agent-workboard) still runs every check but the board's;
# the tests that need the board's cards skip there instead of failing (found syncing to CC-Local).
ON_BOARD = im.board_modules() is not None
NO_BOARD = "no board code in scripts/agent-workboard"
SLUG = "INTERMEDIARY_AFTER_v3"


def make_repo():
    root = Path(tempfile.mkdtemp(prefix="intermediary-"))
    for area in ("orchestration", "current", "history"):
        (root / ".adr" / area / CYCLE).mkdir(parents=True)
    (root / ".adr/orchestration" / CYCLE / "primary_task_list.md").write_text(
        "# cycle\n\n## Phase 1: Change set\n- [x] done\n", encoding="utf-8")
    (root / ".adr/orchestration/2_design").mkdir(parents=True)
    (root / ".adr/README.md").write_text(
        "# ADR\n\n| # | Folder | Scope | Phase | Status |\n|---|---|---|---|---|\n"
        f"| - | `{CYCLE}` | Third cycle | x | done |\n| - | `PRODUCTION_READINESS` | y | z | w |\n",
        encoding="utf-8")
    return root


def opened(root, **kw):
    with redirect_stdout(io.StringIO()):
        return im.new(root, "v3", "assess the ADR", today="2026-12-27", **kw)


def orch(root, name):
    return root / ".adr/orchestration" / SLUG / name


def edit(path, old, new):
    text = path.read_text(encoding="utf-8")
    assert old in text, f"{old!r} not in {path.name}"
    path.write_text(text.replace(old, new, 1), encoding="utf-8")


def errors(root, **kw):
    report, _ = im.check(root, SLUG, **kw)
    return report.errors


class Opening(unittest.TestCase):
    def setUp(self):
        self.root = make_repo()
        self.addCleanup(shutil.rmtree, self.root, ignore_errors=True)

    def test_a_new_session_meets_the_standard_and_the_board_reads_it(self):
        self.assertEqual(opened(self.root), SLUG)
        report, result = im.check(self.root, SLUG)
        self.assertEqual(report.errors, [])
        self.assertEqual(result["stages"], {"1": "Working"})
        if not ON_BOARD:
            self.assertTrue(any("board check was skipped" in w for w in report.warnings))
            return
        self.assertTrue(any(f"adr:{SLUG}:phase-1" in n for n in report.notes))
        self.assertTrue(any(f"adr:{SLUG}:sign-off" in n for n in report.notes))

    def test_the_index_row_goes_straight_after_its_round(self):
        opened(self.root)
        rows = (self.root / ".adr/README.md").read_text(encoding="utf-8").splitlines()
        at = next(i for i, r in enumerate(rows) if f"`{CYCLE}`" in r)
        self.assertIn(f"`{SLUG}`", rows[at + 1])
        opened(self.root)
        rows = (self.root / ".adr/README.md").read_text(encoding="utf-8").splitlines()
        self.assertIn(f"`{SLUG}_2`", rows[at + 2])

    def test_a_second_session_after_the_same_round_gets_2(self):
        opened(self.root)
        self.assertEqual(opened(self.root), SLUG + "_2")

    def test_an_unknown_round_is_refused(self):
        with self.assertRaises(SystemExit):
            im.new(self.root, "v99", "x", today="2026-12-27")

    def test_carrying_copies_only_open_items(self):
        opened(self.root)
        edit(orch(self.root, "register.md"), "## Code that waits on a call (W)\n\nNone yet.",
             "## Code that waits on a call (W)\n\n- W1. Prices (S7 Q1)\n- W2. Map [done: phase 2]")
        second = opened(self.root, carry=SLUG)
        text = (self.root / ".adr/orchestration" / second / "register.md").read_text(encoding="utf-8")
        self.assertIn(f"- W1. Prices (S7 Q1) (carried from {SLUG} W1)", text)
        self.assertNotIn("Map", text)


class Register(unittest.TestCase):
    def setUp(self):
        self.root = make_repo()
        self.addCleanup(shutil.rmtree, self.root, ignore_errors=True)
        opened(self.root)
        self.register = orch(self.root, "register.md")

    def put(self, prefix, body):
        heading = im.HEADINGS[prefix]
        text = self.register.read_text(encoding="utf-8")
        start = text.index(f"## {heading} ({prefix})")
        end = text.index("None yet.", start)
        self.register.write_text(text[:end] + body + text[end + len("None yet."):], encoding="utf-8")

    def test_an_agent_item_no_phase_names_is_an_error(self):
        self.put("C", "- C1. The URL re-check (S6 Q4)")
        self.assertTrue(any("C1 is the agent's to do now" in e for e in errors(self.root)))

    def test_tagging_it_deferred_or_naming_it_in_a_phase_clears_it(self):
        self.put("C", "- C1. The URL re-check (S6 Q4) [deferred: after launch]")
        self.assertEqual(errors(self.root), [])
        self.put("A", "- A1. Index row\n- A2. Old note")
        edit(orch(self.root, "primary_task_list.md"), "## Sign-off",
             "## Phase 2: Records\n- [ ] A1 and A2: the records\n\n## Sign-off")
        self.assertEqual(errors(self.root), [])

    def test_owner_items_need_no_phase(self):
        self.put("X", "- X1. The domain")
        self.put("T", "### The server\n\n- T1. The smoke walk")
        self.assertEqual(errors(self.root), [])

    def test_tests_that_can_run_now_are_the_agents(self):
        self.put("T", "### Can run now\n\n- T1. Page 2 of refunds")
        self.assertTrue(any("T1 is the agent's" in e for e in errors(self.root)))

    def test_a_duplicate_or_misfiled_id_is_an_error(self):
        self.put("W", "- W1. One\n- W1. Two\n- C2. Wrong section")
        found = " ".join(errors(self.root))
        self.assertIn("W1 is used twice", found)
        self.assertIn("C2 is in the (W) section", found)

    def test_a_renamed_or_missing_section_is_an_error(self):
        edit(self.register, "## Legal (L)", "## Lawyers (L)")
        self.assertTrue(any('called "Legal"' in e for e in errors(self.root)))
        edit(self.register, "## Lawyers (L)", "## Not a category")
        self.assertTrue(any("missing sections: Legal (L)" in e for e in errors(self.root)))

    def test_a_phase_that_names_an_unknown_id_is_an_error(self):
        edit(orch(self.root, "primary_task_list.md"), "## Sign-off",
             "## Phase 2: Fixes\n- [ ] C9: not in the register\n\n## Sign-off")
        self.assertTrue(any("names C9, which is not in the register" in e for e in errors(self.root)))

    def test_ranges_and_sub_items(self):
        self.put("C", "- C1. Small limits\n  - C1a. One\n  - C1b. Two\n  - C1c. Three")
        edit(orch(self.root, "primary_task_list.md"), "## Sign-off",
             "## Phase 2: Fixes\n- [ ] C1a to C1c: the limits\n\n## Sign-off")
        self.assertEqual(errors(self.root), [])
        self.assertEqual(im.expand("A1 to A3, C2 and C4"), ["A1", "A2", "A3", "C2", "C4"])

    def test_counts_follow_tags_and_children(self):
        self.put("C", "- C1. Limits\n  - C1a. One [done: phase 1]\n  - C1b. Two [dropped: no]\n"
                      "- C2. Rate limit [done: phase 1]\n- C3. Alerts")
        items = im.parse_register(self.register.read_text(encoding="utf-8"), im.Report())
        row = im.tally(items)["C"]
        self.assertEqual((row["total"], row["open"], row["done"]), (3, 1, 2))

    def test_the_readme_counts_must_match_the_register(self):
        self.put("X", "- X1. The domain\n- X2. Keys")
        with redirect_stdout(io.StringIO()) as out:
            im.status(self.root, SLUG, markdown=True)
        edit(orch(self.root, "README.md"), "| Kind | Items | Open | Who |\n|---|---|---|---|\n",
             out.getvalue())
        self.assertEqual(errors(self.root), [])
        edit(orch(self.root, "README.md"), "| X. Outside connections | 2 | 2 |",
             "| X. Outside connections | 3 | 2 |")
        self.assertTrue(any("counts X as 3 items" in e for e in errors(self.root)))


class Placement(unittest.TestCase):
    def setUp(self):
        self.root = make_repo()
        self.addCleanup(shutil.rmtree, self.root, ignore_errors=True)
        opened(self.root)

    def test_the_readme_must_name_the_round(self):
        edit(orch(self.root, "README.md"), f"Placed after: {CYCLE}", "Placed after: 2_design")
        self.assertTrue(any(f"Placed after: {CYCLE}" in e for e in errors(self.root)))

    def test_the_name_must_follow_the_pattern(self):
        report, _ = im.check(self.root, "INTERMEDIARY_v3")
        self.assertTrue(report.errors)

    def test_round_tags(self):
        (self.root / ".adr/orchestration/15_hardening").mkdir()
        (self.root / ".adr/orchestration/ULTRA_COMPREHENSIVE_FULL_SITE_AUDIT").mkdir()
        self.assertEqual(im.round_session(self.root, "S15"), "15_hardening")
        self.assertEqual(im.round_session(self.root, "AUDIT"), "ULTRA_COMPREHENSIVE_FULL_SITE_AUDIT")
        self.assertEqual(im.round_session(self.root, "v3"), CYCLE)


class PhasesOnTheBoard(unittest.TestCase):
    def setUp(self):
        self.root = make_repo()
        self.addCleanup(shutil.rmtree, self.root, ignore_errors=True)
        opened(self.root)
        self.plan = self.root / ".adr/current" / SLUG / "phase_1.md"

    def archive(self, status):
        edit(self.plan, "Status: in progress", f"Status: {status}")
        target = self.root / ".adr/history" / SLUG / "phase_1.md"
        self.plan.replace(target)
        return target

    def test_a_done_phase_in_history_is_passed_on_the_board(self):
        self.archive("done (2026-12-27)")
        report, result = im.check(self.root, SLUG)
        self.assertEqual(report.errors, [])
        self.assertEqual(result["stages"]["1"], "Passed")

    def test_an_archived_plan_that_is_not_done_is_an_error(self):
        self.archive("in progress")
        self.assertTrue(any("archived but its status" in e for e in errors(self.root)))

    def test_done_needs_a_date(self):
        self.archive("done")
        self.assertTrue(any("needs its date" in e for e in errors(self.root)))

    def test_a_plan_file_without_a_heading_is_an_error(self):
        (self.root / ".adr/current" / SLUG / "phase_2.md").write_text(
            f"# Phase 2: x\n\nSession: {SLUG}\nStatus: planned\n", encoding="utf-8")
        self.assertTrue(any("no '## Phase 2' heading" in e for e in errors(self.root)))

    def test_a_phase_the_board_would_not_see_is_caught(self):
        edit(self.root / ".adr/orchestration" / SLUG / "primary_task_list.md",
             "## Phase 1: The register", "## Step 1: The register")
        self.assertTrue(any("no '## Phase 1: The register'" in e for e in errors(self.root)))

    def test_gates_are_refused(self):
        edit(self.root / ".adr/orchestration" / SLUG / "primary_task_list.md", "## Sign-off",
             "## Gate 1: Launch\n- [ ] x\n\n## Sign-off")
        self.assertTrue(any("not gates" in e for e in errors(self.root)))

    def test_without_board_code_the_check_still_runs(self):
        found = errors(self.root, board=False)
        self.assertEqual(found, [])


@unittest.skipUnless(ON_BOARD, NO_BOARD)
class CommitsOnTheBoard(unittest.TestCase):
    """The board ties a commit to a phase only when it changes one card's ADR files."""

    def setUp(self):
        import subprocess
        self.run_git = lambda *a: subprocess.run(["git", "-C", str(self.root), *a], check=True,
                                                 capture_output=True)
        self.root = make_repo()
        self.addCleanup(shutil.rmtree, self.root, ignore_errors=True)
        self.run_git("init", "-q")
        self.run_git("config", "user.email", "test@example.invalid")
        self.run_git("config", "user.name", "test")
        opened(self.root)
        plan = self.root / ".adr/current" / SLUG / "phase_1.md"
        edit(plan, "Status: in progress", "Status: done (2026-12-27)")
        plan.replace(self.root / ".adr/history" / SLUG / "phase_1.md")

    def commit(self, subject):
        self.run_git("add", "-A")
        self.run_git("commit", "-q", "-m", subject)

    def test_a_phase_commit_lands_on_its_card(self):
        self.commit(f"ADR {SLUG} phase 1: the register")
        report, _ = im.check(self.root, SLUG, commits=True)
        self.assertIn("phase 1: 1 commits on the board", report.notes)
        self.assertFalse([w for w in report.warnings if "is on no card" in w])

    def test_a_commit_that_changes_two_cards_lands_on_none_and_is_reported(self):
        cycle_plan = self.root / ".adr/history" / CYCLE / "phase_1.md"
        cycle_plan.write_text("# Phase 1: Change set\n\nStatus: done (2026-12-22)\n", encoding="utf-8")
        self.commit(f"ADR {SLUG} phase 1: the register and a moved plan")
        report, _ = im.check(self.root, SLUG, commits=True)
        self.assertTrue(any("is on no card" in w for w in report.warnings))
        self.assertTrue(any("ties no commit to phase 1" in w for w in report.warnings))


class OlderBoards(unittest.TestCase):
    """Board releases before the ADR workspace setting take no workspace argument."""

    def test_the_workspace_is_passed_only_where_the_board_takes_it(self):
        def old(root, dirty):
            return root, dirty

        def new(root, dirty, workspace=None):
            return root, dirty, workspace

        self.assertEqual(old(*im.adr_args(old, "r", {})), ("r", {}))
        self.assertEqual(new(*im.adr_args(new, "r", {})), ("r", {}, Path(".adr")))


class TheRealSession(unittest.TestCase):
    """The checked-in sessions meet the standard (skipped where there are none)."""

    def test_every_intermediary_session_in_this_repo(self):
        root = im.ROOT
        slugs = [n for n in im.sessions(root) if im.SLUG.fullmatch(n)]
        for slug in slugs:
            with self.subTest(slug=slug):
                report, _ = im.check(root, slug)
                self.assertEqual(report.errors, [])


if __name__ == "__main__":
    unittest.main()
