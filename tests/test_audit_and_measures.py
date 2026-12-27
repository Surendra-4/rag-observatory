"""What the weekly audit and the weekly measuring make of what their tools say. Neither tool runs here, and nothing is asked of the network."""

import json
import re
import stat

import pytest

from tests.test_smoke import ROOT, script

audit, measures = script("audit"), script("measure_pages")


def pip_audit(*found):
    """What pip-audit writes, for packages with their vulnerabilities."""
    return json.dumps({"dependencies": [
        {"name": "sound", "version": "1.0", "vulns": []},
        {"name": "left-out", "skip_reason": "not on PyPI"},
        *({"name": name, "version": "2.0", "vulns": [
            {"id": ids[0], "aliases": list(ids[1:]), "fix_versions": ["2.1"], "description": ""}]} for name, *ids in found),
    ]})


NPM = {"vulnerabilities": {
    "inner": {"via": [{"url": "https://github.com/advisories/GHSA-aaaa-aaaa-aaaa", "severity": "critical", "range": "<3"}],
              "fixAvailable": {"name": "outer", "version": "4.0.0"}},
    "outer": {"via": ["inner"], "fixAvailable": True},
}}


@pytest.fixture
def tools(monkeypatch):
    """Instead of pip, pip-audit, npm and the list of severities. Each test says what they find."""
    said = {"python": {}, "npm": {}, "severity": {}}

    def run(*command, cwd=None):
        if command[0] == "npm":
            return json.dumps(said["npm"].get("shipped" if "--omit=dev" in command else "all", {"vulnerabilities": {}}))
        return pip_audit(*said["python"].get(said["file"], ()))

    def pip(command, **_):
        said["file"] = command[-1]
        report = command[command.index("--report") + 1]
        with open(report, "w") as file:
            json.dump({"install": [{"metadata": {"name": "torch", "version": "2.9.1+cpu"}}]}, file)

    monkeypatch.setattr(audit, "_run", run)
    monkeypatch.setattr(audit.subprocess, "run", pip)
    monkeypatch.setattr(audit, "_asked", lambda url: {"database_specific": {"severity": said["severity"][url.rsplit("/", 1)[1]]}}
                        if url.rsplit("/", 1)[1] in said["severity"] else {})
    monkeypatch.delenv("GITHUB_STEP_SUMMARY", raising=False)
    return said


def test_all_is_well_where_nothing_is_known(tools, capsys):
    assert audit.main() == 0
    assert capsys.readouterr().out.count("No known vulnerability.") == 2


@pytest.mark.parametrize("severity, stops", [("LOW", 0), ("MODERATE", 0), ("HIGH", 1), ("CRITICAL", 1), (None, 1)])
def test_what_the_live_site_installs_stops_it_from_high_on_or_unrated(tools, capsys, severity, stops):
    tools["python"]["requirements.txt"] = [("a-package", "PYSEC-2026-1", "GHSA-bbbb-bbbb-bbbb", "CVE-2026-1")]
    tools["severity"] = {"GHSA-bbbb-bbbb-bbbb": severity} if severity else {}
    assert audit.main() == stops
    rating = (severity or "not rated").lower()
    assert f"| a-package 2.0 | GHSA-bbbb-bbbb-bbbb | {rating} | 2.1 | **nobody has looked yet** | requirements.txt |" in capsys.readouterr().out


def test_what_only_another_server_or_a_test_installs_is_told_and_does_not_stop_it(tools, capsys):
    tools["python"] = dict.fromkeys(audit.OTHERS, [("a-package", "GHSA-bbbb-bbbb-bbbb")])
    tools["severity"]["GHSA-bbbb-bbbb-bbbb"] = "CRITICAL"
    tools["npm"]["all"] = NPM
    assert audit.main() == 0
    said = capsys.readouterr().out
    assert said.count("a-package") == 1  # under the first of the three files
    assert "| inner <3 | GHSA-aaaa-aaaa-aaaa | critical | outer 4.0.0 |" in said


def test_a_package_of_the_site_that_is_shipped_stops_it(tools, capsys):
    tools["npm"] = {"shipped": NPM, "all": NPM}
    assert audit.main() == 1
    assert "The live site has: inner GHSA-aaaa-aaaa-aaaa (critical)" in capsys.readouterr().out


def test_what_was_looked_at_and_is_not_reached_does_not_stop_it(tools, capsys):
    known = next(iter(audit.NOT_REACHED))
    tools["python"]["requirements.txt"], tools["severity"][known] = [("a-package", known)], "CRITICAL"
    assert audit.main() == 0
    assert audit.NOT_REACHED[known] in capsys.readouterr().out


def test_a_version_is_looked_up_without_what_a_builder_added():
    assert audit._versions({"install": [{"metadata": {"name": "torch", "version": "2.9.1+cpu"}}]}) == ["torch==2.9.1"]


def test_a_tool_that_breaks_is_no_clean_answer(tmp_path):
    with pytest.raises(SystemExit, match="did not work"):
        audit._run("sh", "-c", "echo no registry >&2; exit 1", cwd=tmp_path)


# ---- Measuring ---- #


@pytest.fixture
def lighthouse(monkeypatch, tmp_path):
    """A command of that name which writes the next of the reports that a test lays out."""
    def report(performance=0.9, accessibility=1, paint=1500.0, shift=0.0, blocked=300.0, machine=1000, **other):
        return {
            "categories": {"performance": {"score": performance}, "accessibility": {"score": accessibility}, "best-practices": {"score": 1}, "seo": {"score": 1}},
            "audits": {"largest-contentful-paint": {"numericValue": paint}, "cumulative-layout-shift": {"numericValue": shift},
                       "total-blocking-time": {"numericValue": blocked}},
            "environment": {"benchmarkIndex": machine}, **other,
        }

    def lay_out(*reports):
        for n, one in enumerate(reports):
            (tmp_path / f"report{n}").write_text(json.dumps(report(**one)))

    command = tmp_path / "lighthouse"
    command.write_text('#!/bin/sh\nhere=$(dirname "$0"); n=$(cat "$here/n" 2>/dev/null || echo 0)\necho "$1" >> "$here/asked"\n'
                       'for a; do case $a in --output-path=*) cp "$here/report$n" "${a#*=}";; esac; done; echo $((n + 1)) > "$here/n"\n')
    command.chmod(command.stat().st_mode | stat.S_IXUSR)
    monkeypatch.setenv("PATH", f"{tmp_path}:/usr/bin:/bin")
    monkeypatch.setenv("GITHUB_STEP_SUMMARY", str(tmp_path / "summary.md"))
    lay_out.folder = tmp_path
    return lay_out


def test_the_middle_of_three_counts(lighthouse, capsys):
    lighthouse({"paint": 9000.0}, {"paint": 1200.0}, {"paint": 1400.0})
    assert measures.main(["--site", "http://a.example/", "/privacy"]) == 0
    assert "| Largest paint, ms | 1400 | at most 4000 |" in capsys.readouterr().out
    assert "| Performance | 90 | at least 50 |" in (lighthouse.folder / "summary.md").read_text()
    assert (lighthouse.folder / "asked").read_text().split() == ["http://a.example/privacy"] * 3


@pytest.mark.parametrize("report, told", [
    ({"paint": 4001.0}, "Largest paint, ms 4001"), ({"accessibility": 0.94}, "Accessibility 94"), ({"shift": 0.051}, "Shift 0.051"),
    ({"blocked": 7000.0}, "Blocked, ms 7000"), ({"blocked": 3500.0, "machine": 2000}, "Blocked, ms 7000"),
])
def test_a_page_past_a_limit_fails_the_run(lighthouse, capsys, report, told):
    lighthouse(*[report] * 3)
    assert measures.main(["/privacy"]) == 1
    assert f"Past the limit: /privacy: {told}\n" in capsys.readouterr().out


def test_a_slow_machine_is_not_the_pages_fault(lighthouse, capsys):
    lighthouse(*[{"blocked": 8309.0, "machine": 270}] * 3)
    assert measures.main(["/privacy"]) == 0
    assert "| Blocked, ms | 2243 | at most 6000 |" in capsys.readouterr().out


def test_a_page_that_did_not_load_is_no_number(lighthouse):
    lighthouse(*[{"runtimeError": {"code": "NO_FCP", "message": "The page did not paint"}}] * 3)
    with pytest.raises(SystemExit, match="did not paint"):
        measures.main(["/privacy"])


def test_the_pages_that_are_measured_are_there():
    assert measures.SITE == script("smoke").ADDRESS
    chapters = re.findall(r'^  "?([\w-]+)"?: \{$|^  "?([\w-]+)"?: \{ name:', (ROOT / "frontend/src/lib/learn/chapters.ts").read_text(encoding="utf-8"), re.M)
    assert measures.PAGES[1].removeprefix("/learn/") in {name for pair in chapters for name in pair}
