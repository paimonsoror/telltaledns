#!/usr/bin/env python3
"""REQ: DOC-001, DOC-005, DOC-006 — tests for the checks and tags site/build.py adds to pages:
the alert-rule table of monitoring.html, the order of config.html's sections, the canonical and
social-card tags, sitemap.xml and robots.txt.

Usage: python3 site/build.py --selftest   (or: python3 site/test_site_checks.py)
"""
import json
import os
import shutil
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import build  # noqa: E402

SCHEMA = {"$defs": {"AlertWhen": {"oneOf": [{"const": "upstream_down"}, {"enum": ["node_down", "list_stale"]}]}},
          "properties": {"node": {}, "made_up": {}}}


def table(*kinds):
    rows = "".join('<tr><th scope="row"><code>{}</code></th><td>x</td></tr>'.format(k) for k in kinds)
    return '<section id="alerts"><table>{}</table></section>'.format(rows)


class AlertRules(unittest.TestCase):
    def test_doc_006_every_alert_kind_needs_a_row(self):
        errors = build.alert_rule_errors(SCHEMA, table("upstream_down", "node_down") + "<code>list_stale</code>")
        self.assertEqual(len(errors), 1)
        self.assertIn("`list_stale`", errors[0])
        self.assertEqual(build.alert_rule_errors(SCHEMA, table("upstream_down", "node_down", "list_stale")), [])

    def test_doc_006_a_schema_without_the_kinds_is_an_error(self):
        self.assertTrue(build.alert_rule_errors({"$defs": {"AlertWhen": {}}}, table()))

    def test_doc_006_the_real_page_lists_every_kind(self):
        schema = json.loads(build.read(os.path.join(build.ROOT, "docs", "config-schema.json")))
        page = build.read(os.path.join(build.SITE, "monitoring.html"))
        self.assertGreater(len(build.alert_kinds(schema)), 10)
        self.assertEqual(build.alert_rule_errors(schema, page), [])


class ConfigOrder(unittest.TestCase):
    def test_doc_006_a_section_without_a_place_is_named(self):
        self.assertEqual(len(build.config_order_warnings(SCHEMA)), 1)
        self.assertIn("[made_up]", build.config_order_warnings(SCHEMA)[0])

    def test_doc_006_the_real_schema_is_fully_ordered(self):
        schema = json.loads(build.read(os.path.join(build.ROOT, "docs", "config-schema.json")))
        self.assertEqual(build.config_order_warnings(schema), [])


class Meta(unittest.TestCase):
    PAGE = ('<head><title>A &amp; B</title><meta name="description" content="Says &quot;hi&quot; & more">'
            "</head><body></body>")

    def test_doc_001_tags_come_from_the_title_and_description_escaped_once(self):
        page = build.add_meta("faq.html", self.PAGE)
        self.assertIn('<meta property="og:title" content="A &amp; B">', page)
        self.assertIn('<meta property="og:description" content="Says &quot;hi&quot; &amp; more">', page)
        self.assertIn('<link rel="canonical" href="{}faq.html">'.format(build.SITE_URL), page)
        self.assertIn('<meta name="twitter:card" content="summary_large_image">', page)

    def test_doc_001_the_start_page_is_the_root_and_the_redirect_page_is_left_alone(self):
        self.assertIn('href="{}">'.format(build.SITE_URL), build.add_meta("index.html", self.PAGE))
        self.assertEqual(build.add_meta("install.html", self.PAGE), self.PAGE)

    def test_doc_001_the_card_image_is_a_1200_by_630_png_under_100_kib(self):
        path = os.path.join(build.SITE, "assets", "og-card.png")
        with open(path, "rb") as f:
            head = f.read(24)
        self.assertEqual(head[:8], b"\x89PNG\r\n\x1a\n")
        self.assertEqual((int.from_bytes(head[16:20], "big"), int.from_bytes(head[20:24], "big")), (1200, 630))
        self.assertLess(os.path.getsize(path), 100 * 1024)

    def test_doc_001_sitemap_and_robots(self):
        out = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, out, True)
        build.write_sitemap(out, ["index.html", "install.html", "faq.html"])
        sitemap = build.read(os.path.join(out, "sitemap.xml"))
        self.assertIn("<loc>{}</loc>".format(build.SITE_URL), sitemap)
        self.assertIn("<loc>{}faq.html</loc>".format(build.SITE_URL), sitemap)
        self.assertNotIn("install.html", sitemap)
        self.assertIn("Sitemap: {}sitemap.xml".format(build.SITE_URL), build.read(os.path.join(out, "robots.txt")))


if __name__ == "__main__":
    unittest.main(verbosity=2)
