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


class DisplayPowerTests(BacklightTests):
    def test_switches_bl_power_and_keeps_the_level(self):
        path = self.device("panel_backlight@1", 25, 31)
        (path / "bl_power").write_text("0\n")
        self.assertTrue(admin.brightness_state()["power_control"])
        state = admin.set_display_power(False)
        self.assertFalse(state["on"])
        self.assertEqual((path / "bl_power").read_text().strip(), "4")
        self.assertEqual(state["value"], 25)
        state = admin.set_display_power(True)
        self.assertTrue(state["on"])
        self.assertEqual((path / "bl_power").read_text().strip(), "0")

    def test_without_bl_power_there_is_no_switch(self):
        self.device("panel_backlight@1", 25, 31)
        self.assertFalse(admin.brightness_state()["power_control"])
        with self.assertRaises(admin.AdminError):
            admin.set_display_power(False)

    def test_rejects_a_non_boolean(self):
        path = self.device("panel_backlight@1", 25, 31)
        (path / "bl_power").write_text("0\n")
        for value in (None, 1, "off"):
            with self.assertRaises(admin.AdminError):
                admin.set_display_power(value)


class CategoryTests(unittest.TestCase):
    def state(self, xml):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "library.xml"
            if xml is not None:
                path.write_text(xml)

            class Cfg:
                library_xml = str(path)

            return admin.category_state(Cfg)

    def test_counts_titles_per_category(self):
        state = self.state(
            '<library version="20110515">'
            '<book id="1" path="a.zim" category="wikipedia" tags="_category:wikipedia"/>'
            '<book id="2" path="b.zim" tags="_ftindex:yes;_category:gutenberg"/>'
            '<book id="3" path="c.zim" tags="_category:gutenberg"/>'
            '<book id="4" path="d.zim" tags="maps"/>'
            '<book id="5" path="e.zim" category="other_stuff"/>'
            "</library>"
        )
        self.assertTrue(state["available"])
        self.assertEqual(state["titles"], 5)
        self.assertEqual(
            state["categories"],
            [
                {"name": "gutenberg", "titles": 2},
                {"name": "other stuff", "titles": 1},
                {"name": "wikipedia", "titles": 1},
                {"name": "uncategorised", "titles": 1},
            ],
        )

    def test_missing_index_is_not_an_error_page(self):
        state = self.state(None)
        self.assertFalse(state["available"])
        self.assertEqual(state["error"], "no index yet")

    def test_broken_index_reports_the_parse_error(self):
        state = self.state("<library><book")
        self.assertFalse(state["available"])
        self.assertTrue(state["error"])


class SystemTests(unittest.TestCase):
    def test_reports_clock_and_host(self):
        state = admin.system_state()
        for key in ("epoch", "utc_offset", "tz_abbr", "timezone", "uptime", "hostname", "os"):
            self.assertIn(key, state)
        self.assertNotIn("kernel", state)
        self.assertAlmostEqual(state["epoch"], admin.time.time(), delta=5)

    def test_reads_the_release_file(self):
        old = admin.RELEASE_FILE
        self.addCleanup(setattr, admin, "RELEASE_FILE", old)
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "release"
            admin.RELEASE_FILE = str(path)
            self.assertEqual(admin.system_state()["release"], "")
            path.write_text("R7\n")
            self.assertEqual(admin.system_state()["release"], "R7")
