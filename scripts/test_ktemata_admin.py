"""Tests for the admin's Touch Display 2 backlight control (sysfs read/scale/write)."""

from __future__ import annotations

import importlib.util
import tempfile
import unittest
from pathlib import Path

MODULE_PATH = Path(__file__).resolve().parent / "ktemata-admin.py"
spec = importlib.util.spec_from_file_location("ktemata_admin", MODULE_PATH)
admin = importlib.util.module_from_spec(spec)
spec.loader.exec_module(admin)


class BacklightTests(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        self.root = Path(self.dir.name)
        self.old_dir = admin.BACKLIGHT_DIR
        self.old_name = admin.BACKLIGHT_NAME
        admin.BACKLIGHT_DIR = str(self.root)
        admin.BACKLIGHT_NAME = ""
        self.addCleanup(self.restore)

    def restore(self):
        admin.BACKLIGHT_DIR = self.old_dir
        admin.BACKLIGHT_NAME = self.old_name

    def device(self, name, value, maximum):
        path = self.root / name
        path.mkdir()
        (path / "brightness").write_text(f"{value}\n")
        (path / "max_brightness").write_text(f"{maximum}\n")
        return path

    def test_prefers_a_dsi_or_panel_device(self):
        self.device("acpi_video0", 50, 100)
        self.device("panel-dsi", 500, 937)
        state = admin.brightness_state()
        self.assertTrue(state["available"])
        self.assertEqual(state["device"], "panel-dsi")
        self.assertEqual((state["value"], state["max"], state["percent"]), (500, 937, 53))

    def test_override_selects_the_named_device(self):
        self.device("acpi_video0", 50, 100)
        self.device("panel-dsi", 500, 937)
        admin.BACKLIGHT_NAME = "acpi_video0"
        state = admin.brightness_state()
        self.assertEqual(state["device"], "acpi_video0")
        self.assertEqual(state["percent"], 50)

    def test_set_scales_to_max_and_clamps(self):
        path = self.device("panel-dsi", 500, 937)
        self.assertEqual(admin.set_brightness(50)["value"], 468)
        self.assertEqual(path.joinpath("brightness").read_text().strip(), "468")
        self.assertEqual(admin.set_brightness(0)["value"], 0)
        self.assertEqual(admin.set_brightness(100)["value"], 937)
        self.assertEqual(path.joinpath("brightness").read_text().strip(), "937")

    def test_rejects_bad_percent_values(self):
        self.device("panel-dsi", 500, 937)
        for value in (-1, 101, "50", True, None):
            with self.subTest(value=value):
                with self.assertRaises(admin.AdminError) as caught:
                    admin.set_brightness(value)
                self.assertEqual(caught.exception.status, admin.HTTPStatus.BAD_REQUEST)

    def test_missing_device_disables_the_slider(self):
        state = admin.brightness_state()
        self.assertFalse(state["available"])
        self.assertEqual(state["reason"], "missing")
        with self.assertRaises(admin.AdminError) as caught:
            admin.set_brightness(50)
        self.assertEqual(caught.exception.status, admin.HTTPStatus.SERVICE_UNAVAILABLE)

    def test_override_for_an_absent_device_reports_it(self):
        self.device("panel-dsi", 500, 937)
        admin.BACKLIGHT_NAME = "not-a-panel"
        state = admin.brightness_state()
        self.assertFalse(state["available"])
        self.assertIn("not-a-panel", state["error"])


if __name__ == "__main__":
    unittest.main()
