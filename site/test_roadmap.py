#!/usr/bin/env python3
"""REQ: DOC-006 — tests for the releases and roadmap page site/build.py renders (roadmap.html):
which versions count as shipped, reading every release notes file, escaping and linking, and the
cases where git has no tags to give.

Usage: python3 site/build.py --selftest   (or: python3 site/test_roadmap.py)
"""
import datetime
import html.parser
import os
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import build  # noqa: E402

PLACEHOLDERS = ("summary", "cadence", "next", "areas", "releases", "documented")
PAGE = "\n".join("<!-- @roadmap-{} -->".format(x) for x in PLACEHOLDERS)
ADRS = [{"id": "ADR-{:03d}".format(n), "num": n, "title": "t", "status": "Accepted"} for n in range(1, 342)]


class Balance(html.parser.HTMLParser):
    """Finds tags that don't close in order, and any element a release note could have brought in."""
    VOID = {"input", "br", "path", "circle", "meta", "link", "img", "hr"}

    def __init__(self):
        super().__init__()
        self.stack, self.bad, self.tags = [], [], set()

    def handle_starttag(self, tag, attrs):
        self.tags.add(tag)
        if tag not in self.VOID:
            self.stack.append(tag)

    def handle_startendtag(self, tag, attrs):
        self.tags.add(tag)

    def handle_endtag(self, tag):
        if not self.stack or self.stack.pop() != tag:
            self.bad.append(tag)


def check_html(test, fragment):
    p = Balance()
    p.feed(fragment)
    p.close()
    test.assertEqual((p.bad, p.stack), ([], []))
    return p.tags


def tree(test, notes, version="0.3.0"):
    """A made-up repository with the files the page is built from."""
    root = tempfile.mkdtemp()
    test.addCleanup(shutil.rmtree, root, True)
    files = {
        "Cargo.toml": '[workspace]\nmembers = []\n\n[workspace.package]\nedition = "2021"\nversion = "{}"\n'.format(version),
        "spec/10-roadmap-and-tasks.md": "## M10 — Gate\n- [x] **T1.1 Done.** *(X)*\n- [ ] **T10.5 On other hardware.** more\n",
        "docs/v1-gate.md": "## Next\n\nTracked. Left: one <thing>.\n",
    }
    for v, text in notes.items():
        files["deploy/release/notes/v{}.md".format(v)] = text
    for name, text in files.items():
        path = os.path.join(root, name)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w", encoding="utf-8") as f:
            f.write(text)
    return root


def render(root, tags=(), complete=True):
    with mock.patch.object(build, "release_tags", return_value=(dict(tags), complete)):
        return build.render_roadmap(PAGE, ADRS, root)


class Shipped(unittest.TestCase):
    NOTES = {(0, 9, 0): "", (0, 10, 0): "", (0, 11, 0): ""}

    def test_doc_006_versions_sort_as_numbers(self):
        shipped, _, _ = build.split_releases(self.NOTES, {v: "" for v in self.NOTES}, True, (0, 12, 0))
        self.assertEqual([v for v, _ in shipped], [(0, 11, 0), (0, 10, 0), (0, 9, 0)])

    def test_doc_006_an_untagged_version_in_progress_is_a_draft(self):
        tags = {(0, 9, 0): "2026-11-29", (0, 10, 0): "2026-12-04"}
        shipped, drafts, warnings = build.split_releases(self.NOTES, tags, True, (0, 11, 0))
        self.assertEqual((drafts, warnings), ([(0, 11, 0)], []))
        self.assertNotIn((0, 11, 0), [v for v, _ in shipped])

    def test_doc_006_an_old_untagged_version_is_left_off_with_a_warning(self):
        shipped, drafts, warnings = build.split_releases(self.NOTES, {(0, 10, 0): ""}, True, (0, 11, 0))
        self.assertEqual([v for v, _ in shipped], [(0, 10, 0)])
        self.assertEqual(len(warnings), 1)

    def test_doc_006_a_tag_without_notes_is_still_a_release(self):
        shipped, _, _ = build.split_releases({}, {(0, 8, 1): "2026-11-24"}, True, (0, 9, 0))
        self.assertEqual(shipped, [((0, 8, 1), "2026-11-24")])

    def test_doc_006_without_tags_the_workspace_version_decides(self):
        shipped, drafts, _ = build.split_releases(self.NOTES, {}, False, (0, 11, 0))
        self.assertEqual(([v for v, _ in shipped], drafts), ([(0, 10, 0), (0, 9, 0)], [(0, 11, 0)]))

    def test_doc_006_missing_git_gives_no_tags(self):
        for error in (OSError("no git"), subprocess.CalledProcessError(128, "git")):
            with mock.patch.object(build.subprocess, "check_output", side_effect=error):
                self.assertEqual(build.release_tags("."), ({}, False))

    def test_doc_006_a_shallow_clone_is_not_complete(self):
        def git(args, **_):
            return b"true\n" if "rev-parse" in args else b"v0.1.0 2026-10-07\nv0.2.0-rc 2026-10-08\nintegration 2026-10-08\n"

        with mock.patch.object(build.subprocess, "check_output", side_effect=git):
            self.assertEqual(build.release_tags("."), ({(0, 1, 0): "2026-10-07"}, False))


class Rendering(unittest.TestCase):
    NOTES = {
        "0.1.0": "First <script>alert(1)</script> release.\n\n## Highlights\n"
                 "- **Blocking \"lists\"** [x](https://e.test/\"onmouseover=1) `#9` ADR-001, see #7.\n"
                 "```\n## not a heading <b>\n```\n",
        "0.2.0": "Second.\n\nRead **Upgrading from 0.1** below first.\n\n## Fixes\n- **Cluster**: fixed (#12, thanks). "
                 "[#13](https://e.test/13)\n\n## Upgrading from 0.1\n- x\n\n## Known issues\n- y\n\n## For developers\n"
                 "- New ADRs: **ADR-002 to ADR-004** (all Proposed); ADR-099 amended.\n",
        "0.3.0": "Third, not out. #99\n\n## Highlights\n- **A drill**.\n",
    }
    TAGS = {(0, 1, 0): "2026-10-07", (0, 2, 0): "2026-10-08"}

    def setUp(self):
        self.page = render(tree(self, self.NOTES), self.TAGS)

    def test_doc_006_text_from_the_notes_is_escaped(self):
        tags = check_html(self, self.page)
        self.assertNotIn("script", tags)
        self.assertNotIn('href="https://e.test/"', self.page)  # a URL with a quote is left as text
        self.assertIn("&lt;script&gt;", self.page)
        self.assertIn("## not a heading &lt;b&gt;", self.page)
        self.assertIn("one &lt;thing&gt;.", self.page)

    def test_doc_006_issue_numbers_become_links_outside_code_and_links(self):
        self.assertIn('see <a href="{}/issues/7">#7</a>.'.format(build.REPO), self.page)
        self.assertIn("<code>#9</code>", self.page)
        self.assertIn('<a href="https://e.test/13">#13</a>', self.page)
        self.assertNotIn("issues/9\"", self.page)
        self.assertEqual(build.link_issues("a&#39;b #3x"), "a&#39;b #3x")

    def test_doc_006_decision_records_link_to_their_part(self):
        self.assertIn('href="{}">ADR-001</a>'.format(build.adr_href("ADR-001")), self.page)
        self.assertIn('href="{}">ADR-002 to ADR-004</a>'.format(build.adr_href("ADR-002")), self.page)
        self.assertIn('data-adrs="ADR-002 ADR-003 ADR-004"', self.page)

    def test_doc_006_a_draft_is_only_under_what_is_next(self):
        self.assertIn('<article class="card rm-dev" id="v0-3-0">', self.page)
        self.assertNotIn('rm-card" id="v0-3-0"', self.page)
        self.assertNotIn('href="#v0-3-0"', self.page)

    def test_doc_006_a_draft_shows_only_its_version(self):
        marker = "ZZDRAFTMARKER"
        draft = (
            "{m} lead #987654.\n\nRead **Upgrading {m}** below.\n\n## Highlights\n- **{m} DNSSEC cluster**: x "
            "(#987655).\n\n## Security\n- {m}\n\n## Fixes\n- **{m}**.\n\n## Upgrading {m}\n- {m}\n\n"
            "## Known issues\n- {m}\n\n## For developers\n- New ADRs: ADR-005 {m}.\n\n## Thanks\n- {m}, #987656\n"
        ).format(m=marker)
        template = build.read(os.path.join(build.SITE, "roadmap.html"))
        pages = []
        for text in (draft, ""):
            root = tree(self, dict(self.NOTES, **{"0.3.0": text}))
            with mock.patch.object(build, "release_tags", return_value=(self.TAGS, True)):
                pages.append(build.add_meta("roadmap.html", build.render_roadmap(template, ADRS, root)))
        page = pages[0]
        for leak in (marker, "98765", "v0.3.0.md"):
            self.assertNotIn(leak.lower(), page.lower())
        # Whatever the draft says, the page is the same: no count, filter, dot or tag comes from it.
        self.assertEqual(page, pages[1])
        card = re.search(r'<article class="card rm-dev".*?</article>', page, re.S).group(0)
        self.assertEqual(" ".join(re.sub(r"<[^>]+>", " ", card).split()), "In development: v0.3.0 not released yet")
        self.assertNotIn("<a ", card)
        # The search index and the sitemap are made from the built page.
        out = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, out, True)
        os.makedirs(os.path.join(out, "assets"))
        with open(os.path.join(out, "roadmap.html"), "w", encoding="utf-8") as f:
            f.write(page)
        build.build_search_index(out, ["roadmap.html"])
        build.write_sitemap(out, ["roadmap.html"])
        for name in ("assets/search-index.json", "sitemap.xml"):
            self.assertNotIn(marker.lower(), build.read(os.path.join(out, name)).lower())

    def test_doc_006_other_open_tasks_are_counted(self):
        self.assertNotIn("more task", self.page)  # the one open task is the gate's, and it is listed
        root = tree(self, self.NOTES)
        with open(os.path.join(root, "spec", "10-roadmap-and-tasks.md"), "a", encoding="utf-8") as f:
            f.write("## M13 \u2014 Ops\n- [ ] **T13.1 A.** x\n- [ ] **T13.2 B.** x\n")
        page = render(root, self.TAGS)
        self.assertIn("2 more tasks are open in other milestones", page)
        self.assertIn('<a href="{}spec/10-roadmap-and-tasks.md">the roadmap file</a>'.format(build.GH), page)

    def test_doc_006_the_upgrade_line_links_to_its_section(self):
        self.assertIn("v0.2.0.md#upgrading-from-01", self.page)
        self.assertIn("1 of the 2 releases", self.page)

    def test_doc_006_open_tasks_and_the_gate_are_listed(self):
        self.assertIn("On other hardware", self.page)
        self.assertIn("1 of 2</span>", self.page)

    def test_doc_006_empty_notes_and_no_releases_still_render(self):
        page = render(tree(self, {"0.1.0": ""}), {(0, 1, 0): ""})
        check_html(self, page)
        self.assertIn("v0.1.0", page)
        page = render(tree(self, {}), {}, False)
        check_html(self, page)
        self.assertIn("No releases found.", page)

    def test_doc_006_without_git_the_page_has_no_dates_and_no_rail(self):
        page = render(tree(self, self.NOTES), {}, False)
        check_html(self, page)
        self.assertIn('rm-card" id="v0-2-0"', page)
        self.assertNotIn("<time", page)
        self.assertNotIn("<svg", page)
        self.assertNotIn("latest", page)


class ManyReleases(unittest.TestCase):
    """A few years of releases, each about the size of the notes files so far."""
    COUNT = 150

    def setUp(self):
        item = "- **Blocking lists**: " + "a sentence of the usual length about what changed. " * 5 + "(#{}).\n"
        notes = {}
        for n in range(1, self.COUNT + 1):
            notes["0.{}.0".format(n)] = (
                "Release {n}: " + "the summary line of it, as long as they are. " * 5 + "\n\n## Highlights\n{h}"
                "\n## Fixes\n{f}\n## For developers\n- New ADRs: ADR-002 to ADR-030.\n"
            ).format(n=n, h="".join(item.format(1000 + n) for _ in range(20)), f="".join(item.format(2000 + n) for _ in range(15)))
        start = datetime.date(2027, 1, 1)
        tags = {(0, n, 0): (start + datetime.timedelta(days=4 * n)).isoformat() for n in range(1, self.COUNT + 1)}
        template = build.read(os.path.join(build.SITE, "roadmap.html"))
        for name in ("header", "footer"):
            template = template.replace("<!-- @{} -->".format(name),
                                        build.read(os.path.join(build.SITE, "partials", name + ".html")))
        root = tree(self, notes, "0.{}.0".format(self.COUNT + 1))
        with mock.patch.object(build, "release_tags", return_value=(tags, True)):
            self.page = build.add_meta("roadmap.html", build.render_roadmap(template, ADRS, root))

    def test_doc_005_many_releases_stay_under_the_page_limit(self):
        self.assertLess(len(self.page.encode("utf-8")), build.PAGE_BUDGET)
        self.assertEqual(self.page.count("<details class=\"card rm-card\""), build.FULL_RELEASES)
        self.assertEqual(self.page.count("<div class=\"card rm-card rm-old\""), self.COUNT - build.FULL_RELEASES)

    def test_doc_006_links_to_older_releases_still_work(self):
        newest_old = self.COUNT - build.FULL_RELEASES
        self.assertIn('<details class="card rm-card" id="v0-{}-0"'.format(newest_old + 1), self.page)
        for n in (1, newest_old):
            self.assertIn('<div class="card rm-card rm-old" id="v0-{}-0"'.format(n), self.page)
            self.assertIn('<span id="v0.{}.0" class="rm-ver">'.format(n), self.page)
            self.assertIn('<a href="#v0-{}-0" class="rm-dot">'.format(n), self.page)
            self.assertIn('href="{}deploy/release/notes/v0.{}.0.md">Full notes for v0.{}.0</a>'.format(build.GH, n, n), self.page)
        self.assertIn('data-issues="#1001 #2001"', self.page)

    def test_doc_006_an_older_release_without_notes_links_to_its_tag(self):
        card = build.release_card((0, 8, 1), "2026-11-24", None, set(), False, True)
        check_html(self, card)
        self.assertIn('href="{}/releases/tag/v0.8.1">On GitHub: v0.8.1</a>'.format(build.REPO), card)


class RealNotes(unittest.TestCase):
    def test_doc_006_every_notes_file_is_read_whole(self):
        notes = build.load_notes(build.NOTES_DIR)
        files = [n for n in os.listdir(build.NOTES_DIR) if n.endswith(".md")]
        self.assertEqual(len(notes), len(files), "a file in deploy/release/notes/ is not named vX.Y.Z.md")
        for v, text in notes.items():
            with self.subTest(version=build.ver_str(v)):
                parsed = build.parse_notes(text)
                self.assertTrue(parsed["lead"], "no paragraph before the first heading")
                self.assertEqual(sum(len(build.bullets(x)) for x in parsed["sections"].values()),
                                 len(re.findall(r"^- ", text, re.M)))
                card = build.release_card(v, "2027-01-01", text, {a["id"] for a in ADRS}, False)
                check_html(self, card)
                for title in ("Highlights", "Fixes", "Security", "Thanks"):
                    self.assertEqual("<h3>{}</h3>".format(title) in card, title in parsed["sections"])
                if any(l.startswith("- New ") and re.search(r"ADR|decision", l) for l in parsed["sections"].get("For developers", [])):
                    self.assertIn("Decisions recorded", card)
                # No Markdown is left over outside code.
                plain = re.sub(r"<code>.*?</code>|<pre>.*?</pre>", "", card, flags=re.S)
                self.assertNotIn("**", plain)
                self.assertNotRegex(plain, r"\]\(https?:")

    def test_doc_006_the_real_page_renders_with_and_without_tags(self):
        page = build.read(os.path.join(build.SITE, "roadmap.html"))
        adrs = build.parse_adrs()
        for tags in (build.release_tags(build.ROOT), ({}, False)):
            with mock.patch.object(build, "release_tags", return_value=tags):
                out = build.render_roadmap(page, adrs)
            self.assertNotIn("<!-- @roadmap", out)
            self.assertLess(len(out.encode("utf-8")), build.PAGE_BUDGET)


if __name__ == "__main__":
    unittest.main(verbosity=2)
