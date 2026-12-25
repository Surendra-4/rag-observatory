"""Ask search engines to read the site's pages again (https://www.indexnow.org). Stdlib only.

    python scripts/indexnow.py                              says what it would send
    python scripts/indexnow.py --send                       every page in the live site's sitemap
    python scripts/indexnow.py --send /learn /findings      only these

Bing, which Copilot searches, takes part, and Yandex, Seznam, Naver, Yep and Amazon do. Google does not. It is a hint: a page
they were told of is not sure to be listed. `.github/workflows/indexnow.yml` runs this once a change to the site is live.

Only pages in the site's own sitemap can be named, so no address that needs an account ever leaves here. A call that fails or
is refused is a line in the log and no error: nothing waits for it.
"""

import argparse
import json
import re
import urllib.request
from pathlib import Path
from urllib.parse import urlsplit
from xml.etree import ElementTree

FRONTEND = Path(__file__).resolve().parent.parent / "frontend"
ENDPOINT = "https://api.indexnow.org/indexnow"
LOC = "{http://www.sitemaps.org/schemas/sitemap/0.9}loc"
TIMEOUT = 20


def address() -> str:
    """The public site, from the one place that names it."""
    found = re.search(r'NEXT_PUBLIC_SITE_URL \?\? ""\)\.trim\(\) \|\| "(https://[^"/]+)"', (FRONTEND / "src/lib/site.ts").read_text())
    if not found:
        raise SystemExit("frontend/src/lib/site.ts does not name the site any more in the way this reads it.")
    return found[1]


def public_key() -> str:
    """The name and the content of the one text file in ``frontend/public`` that has its own name in it.

    It is no secret. The site serves it at /<key>.txt for everyone to read: that is how the protocol shows that whoever names the
    site's pages may do so. It was drawn at random (``secrets.token_hex(16)``) and opens nothing. To change it, rename the file and
    write the new name into it.
    """
    keys = [file.stem for file in (FRONTEND / "public").glob("*.txt") if file.read_text().strip() == file.stem]
    if len(keys) != 1:
        raise SystemExit(f"There should be one key file in frontend/public, and there are {len(keys)}.")
    return keys[0]


def read(url: str) -> bytes:
    with urllib.request.urlopen(url, timeout=TIMEOUT) as response:
        return response.read()


def message(site: str, paths: list[str]) -> dict:
    """What to send about the pages at ``paths``, or about every page there is to find."""
    key = public_key()
    listed = [entry.text or "" for entry in ElementTree.fromstring(read(f"{site}/sitemap.xml")).iter(LOC)]
    wanted = [site + path for path in paths] or listed
    host = urlsplit(site).netloc
    wrong = [url for url in wanted if url not in listed or urlsplit(url).netloc != host]
    if wrong:
        raise SystemExit(f"Not a page in the sitemap of {site}: {', '.join(wrong)}")
    if read(f"{site}/{key}.txt").decode().strip() != key:
        raise SystemExit(f"{site}/{key}.txt does not show the key.")
    return {"host": host, "key": key, "urlList": wanted}


def main(args: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description=(__doc__ or "").splitlines()[0])
    parser.add_argument("paths", nargs="*", help="pages such as /learn; none for all of them")
    parser.add_argument("--site", default=address(), help="another address of the site (default: %(default)s)")
    parser.add_argument("--send", action="store_true")
    asked = parser.parse_args(args)
    try:
        body = message(asked.site.rstrip("/"), asked.paths)
        print("\n".join(body["urlList"]))
        if not asked.send:
            return print("Nothing was sent. Add --send to send it.")
        request = urllib.request.Request(ENDPOINT, json.dumps(body).encode(), {"Content-Type": "application/json; charset=utf-8"})
        with urllib.request.urlopen(request, timeout=TIMEOUT) as response:
            print(f"Sent. The answer was {response.status}.")  # 200, or 202 while they still look at the key
    except (OSError, ElementTree.ParseError) as error:  # no connection, a refusal, no sitemap
        print(f"The search engines were not told: {error}")


if __name__ == "__main__":
    main()
