"""Run from apps/axon. Downloads only the public, hash-pinned test assets."""
import hashlib
import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory

base = Path(__file__).resolve().parent
reference = json.loads((base / "observations.json").read_text())
assets = {
    "web-form.html": "https://www.selenium.dev/selenium/web/web-form.html",
    "hovers": "https://the-internet.herokuapp.com/hovers",
    "img/avatar-blank.jpg": "https://the-internet.herokuapp.com/img/avatar-blank.jpg",
    "todomvc": "https://demo.playwright.dev/todomvc/",
}
for part in ["base.css", "index.css", "js/director.js", "js/bundle.js"]:
    assets[part] = assets["todomvc"] + part
for url in ["//cdn.jsdelivr.net/npm/bootstrap@5.1.0/dist/css/bootstrap.min.css","//code.jquery.com/jquery-3.6.0.min.js","//cdn.jsdelivr.net/npm/bootstrap@5.1.0/dist/js/bootstrap.bundle.min.js","//unpkg.com/bootstrap-datepicker@1.9.0/dist/js/bootstrap-datepicker.min.js","//unpkg.com/bootstrap-datepicker@1.9.0/dist/css/bootstrap-datepicker3.min.css","//the-internet.herokuapp.com/js/vendor/jquery-3.7.1.min.js","//the-internet.herokuapp.com/js/foundation/foundation.js","//the-internet.herokuapp.com/js/foundation/foundation.alerts.js","//the-internet.herokuapp.com/css/app.css"]:
    assets[url.split("/")[-1]] = "https:" + url


def digest(file):
    return hashlib.sha256(file.read_bytes()).hexdigest()


def check(value, expected, label):
    if value != expected:
        raise SystemExit(f"Reference mismatch: {label}")


def verify(data):
    check(data["scriptHash"], digest(base / "probe.cjs"), "probe")
    check(data["fixtures"], reference["fixtures"], "fixtures")
    rows = data["results"]
    keys = {(r["mode"], r["round"], r["name"]) for r in rows}
    check((len(keys), len(rows)), (165, 165), "trial count")
    for row in rows:
        check(row["errors"], [], "page errors")
        check(row.get("error"), None, "driver error")
        check(row["ok"], row["got"] == row["want"], "outcome")
        if row["mode"] == "cdp":
            check("not attached" in row["postDetach"], True, "detach")
    for mode in ["script", "cdp"]:
        paired = [r for r in rows if r["mode"] == mode and not r["name"].endswith("-dom")]
        check(len(paired), 75, mode)
        for category, group in [
            ("all", paired),
            ("excl. trust control", [r for r in paired if r["name"] != "event-trust-control"]),
            ("public", [r for r in paired if r["name"] in {
                "selenium-form", "datepicker", "range-key", "css-hover", "react-add", "react-check"}]),
        ]:
            print(mode, category, sum(r["ok"] for r in group), "/", len(group))
    for name in sorted({r["name"] for r in rows}):
        print(name, {mode: sum(r["ok"] for r in rows if r["mode"] == mode and r["name"] == name)
                     for mode in ["script", "cdp"] if not (mode == "cdp" and name.endswith("-dom"))})


verify(reference)
if sys.argv[1:] == ["--run"]:
    with TemporaryDirectory() as temp:
        for filename, url in assets.items():
            dest = Path(temp) / filename
            dest.parent.mkdir(parents=True, exist_ok=True)
            subprocess.run(["curl", "-fsSL", "--max-time", "40", "--proto", "=https", url, "-o", dest], check=True)
            key = "/" + filename
            if "the-internet." in url:
                key = "/" + url.split(".com/")[-1]
            elif filename != "web-form.html" and "demo.playwright." not in url:
                key = url.replace("https:", "http:")
            check(digest(dest), reference["fixtures"][key], filename)
        result = subprocess.check_output(["node", base / "probe.cjs", temp, "5"])
        target = Path("axon-browser-replay.json")
        with target.open("xb") as output:
            output.write(result)
        verify(json.loads(result))
