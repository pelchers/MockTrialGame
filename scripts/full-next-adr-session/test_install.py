#!/usr/bin/env python3
"""Focused tests for the safe managed-block installer."""
from __future__ import annotations

import importlib.util
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).with_name("install.py")
spec = importlib.util.spec_from_file_location("next_adr_install", SCRIPT)
module = importlib.util.module_from_spec(spec)
assert spec and spec.loader
spec.loader.exec_module(module)


class ManagedBlockTests(unittest.TestCase):
    marker = "next-full-adr-session convention"
    block = (
        "<!-- BEGIN next-full-adr-session convention -->\n"
        "## Next ADR Session Convention\n"
        "- Finish the whole session.\n"
        "<!-- END next-full-adr-session convention -->\n"
    ).encode()

    def test_append_is_idempotent(self):
        first, changed = module.replace_or_append(b"# Project\n", self.block, self.marker)
        second, changed_again = module.replace_or_append(first, self.block, self.marker)
        self.assertTrue(changed)
        self.assertFalse(changed_again)
        self.assertEqual(first, second)

    def test_update_changes_only_managed_block(self):
        old = b"# Project\n\n<!-- BEGIN next-full-adr-session convention -->\nold\n<!-- END next-full-adr-session convention -->\n\n## Local\nkeep\n"
        updated, changed = module.replace_or_append(old, self.block, self.marker)
        self.assertTrue(changed)
        self.assertIn(b"## Local\nkeep\n", updated)
        self.assertIn(b"Finish the whole session.", updated)

    def test_preserves_crlf(self):
        updated, _ = module.replace_or_append(b"# Project\r\n", self.block, self.marker)
        self.assertIn(b"\r\n", updated)
        self.assertNotIn(b"\n", updated.replace(b"\r\n", b""))

    def test_refuses_duplicate_markers(self):
        malformed = self.block + self.block
        with self.assertRaises(module.Refusal):
            module.replace_or_append(malformed, self.block, self.marker)

    def test_sync_manifest_includes_cdp_and_cspsp(self):
        targets = {str(p).replace("/", "\\").casefold() for p in module.listed_targets()}
        self.assertIn(r"c:\app\cdp", targets)
        self.assertIn(r"c:\app\csp\cspsp", targets)

    def test_install_preserves_local_text_and_verifies_repeat(self):
        with tempfile.TemporaryDirectory() as tmp:
            target = Path(tmp)
            for rel in module.INSTRUCTION_FILES:
                path = target / rel
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes(b"# Local file\r\n\r\n## Keep this section\r\nlocal text\r\n")
            self.assertTrue(module.install(target, apply=True, verify=False))
            self.assertTrue(module.install(target, apply=False, verify=True))
            for rel in module.INSTRUCTION_FILES:
                self.assertIn(b"## Keep this section\r\nlocal text\r\n", (target / rel).read_bytes())

    def test_install_refuses_changed_component_file(self):
        with tempfile.TemporaryDirectory() as tmp:
            target = Path(tmp)
            for rel in module.INSTRUCTION_FILES:
                path = target / rel
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text("# Local file\n", encoding="utf-8")
            conflict = target / module.COPY_FILES[-1]
            conflict.parent.mkdir(parents=True, exist_ok=True)
            conflict.write_text("local component edit\n", encoding="utf-8")
            self.assertFalse(module.install(target, apply=False, verify=False))
            self.assertEqual(conflict.read_text(encoding="utf-8"), "local component edit\n")


if __name__ == "__main__":
    unittest.main(verbosity=2)
