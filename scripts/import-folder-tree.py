# ruff: noqa: T201
# /// script
# requires-python = ">=3.11"
# dependencies = ["requests>=2.32"]
# ///
"""
Import a folder export (for example from Laserfiche) into Paperless-ngx folders.

Every directory becomes a folder (a storage path named by its full path), and
every file is uploaded into the folder it was found in, so the folder browser
shows the same structure as the export.

    uv run scripts/import-folder-tree.py /path/to/export \\
        --url http://localhost:8000 --user admin --password ... [--prefix Egypt]

    # just list files that appear in more than one folder, upload nothing
    uv run scripts/import-folder-tree.py /path/to/export --duplicates-only

Credentials can also come from PAPERLESS_URL, PAPERLESS_TOKEN or
PAPERLESS_USER / PAPERLESS_PASSWORD. Re-running is safe: existing folders are
reused and a file that is already in its folder is skipped. A file that appears
in several folders is imported into each of them, because Paperless accepts
duplicates unless PAPERLESS_CONSUMER_DELETE_DUPLICATES is set; use
--duplicates-only to list such files first.
"""

from __future__ import annotations

import argparse
import hashlib
import os
import sys
from collections import defaultdict
from pathlib import Path

import requests
from requests.adapters import HTTPAdapter
from urllib3.util.retry import Retry

INVALID = set('\\:*?"<>|{}')
MAX_PATH = 128


def folder_path(prefix: str, relative: Path) -> str:
    parts = [p.strip() for p in [*prefix.split("/"), *relative.parts] if p.strip()]
    return "/".join(parts)


def find_files(root: Path) -> list[Path]:
    files = []
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = sorted(d for d in dirnames if not d.startswith("."))
        files.extend(
            Path(dirpath) / name
            for name in sorted(filenames)
            if not name.startswith(".") and name.lower() != "thumbs.db"
        )
    return files


def report_duplicates(root: Path, files: list[Path]) -> int:
    by_hash: dict[str, list[Path]] = defaultdict(list)
    for file in files:
        by_hash[hashlib.sha256(file.read_bytes()).hexdigest()].append(file)
    groups = [paths for paths in by_hash.values() if len(paths) > 1]
    if not groups:
        print("No file appears more than once.")
        return 0
    print(f"{len(groups)} file(s) appear in more than one place:")
    for paths in groups:
        print()
        for path in paths:
            print(f"  {path.relative_to(root)}")
    return len(groups)


class Paperless:
    def __init__(
        self,
        url: str,
        token: str | None,
        user: str | None,
        password: str | None,
    ):
        self.url = url.rstrip("/") + "/api/"
        self.session = requests.Session()
        retry = Retry(
            total=5,
            backoff_factor=1,
            status_forcelist=(429, 500, 502, 503, 504),
            allowed_methods=None,
        )
        self.session.mount("http://", HTTPAdapter(max_retries=retry))
        self.session.mount("https://", HTTPAdapter(max_retries=retry))
        self.session.headers["Accept"] = "application/json; version=9"
        if token:
            self.session.headers["Authorization"] = f"Token {token}"
        elif user:
            self.session.auth = (user, password or "")
        else:
            sys.exit("Give --token, or --user and --password.")

    def storage_paths(self) -> dict[str, int]:
        result: dict[str, int] = {}
        url = self.url + "storage_paths/?page_size=1000"
        while url:
            page = self.session.get(url, timeout=60)
            page.raise_for_status()
            data = page.json()
            for sp in data["results"]:
                result.setdefault(folder_path("", Path(sp["name"])).lower(), sp["id"])
            url = data["next"]
        return result

    def create_folder(self, path: str) -> int:
        response = self.session.post(
            self.url + "storage_paths/",
            json={
                "name": path,
                "path": f"{path}/{{{{ title }}}}",
                "match": "",
                "matching_algorithm": 0,
                "is_insensitive": True,
            },
            timeout=60,
        )
        if not response.ok:
            raise RuntimeError(f"Creating folder {path!r} failed: {response.text}")
        return response.json()["id"]

    def has_document(self, checksum: str, storage_path: int) -> bool:
        response = self.session.get(
            self.url + "documents/",
            params={
                "checksum__iexact": checksum,
                "storage_path__id": storage_path,
                "page_size": 1,
                "fields": "id",
            },
            timeout=60,
        )
        response.raise_for_status()
        return response.json()["count"] > 0

    def upload(self, file: Path, storage_path: int) -> str:
        with file.open("rb") as handle:
            response = self.session.post(
                self.url + "documents/post_document/",
                data={"title": file.stem, "storage_path": storage_path},
                files={"document": (file.name, handle)},
                timeout=600,
            )
        if not response.ok:
            raise RuntimeError(f"Uploading {file} failed: {response.text}")
        return response.text


def main() -> int:
    parser = argparse.ArgumentParser(
        description=__doc__,
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    parser.add_argument("source", type=Path, help="the exported folder tree")
    parser.add_argument(
        "--prefix",
        default="",
        help="folder to import under, e.g. Egypt",
    )
    parser.add_argument(
        "--url",
        default=os.environ.get("PAPERLESS_URL", "http://localhost:8000"),
    )
    parser.add_argument("--token", default=os.environ.get("PAPERLESS_TOKEN"))
    parser.add_argument("--user", default=os.environ.get("PAPERLESS_USER"))
    parser.add_argument("--password", default=os.environ.get("PAPERLESS_PASSWORD"))
    parser.add_argument("--dry-run", action="store_true", help="show what would happen")
    parser.add_argument(
        "--duplicates-only",
        action="store_true",
        help="only report files found in more than one folder",
    )
    args = parser.parse_args()

    root = args.source.resolve()
    if not root.is_dir():
        sys.exit(f"{root} is not a directory")
    files = find_files(root)
    print(f"Found {len(files)} file(s) in {root}")
    report_duplicates(root, files)
    if args.duplicates_only:
        return 0

    folders: dict[str, list[Path]] = defaultdict(list)
    problems = []
    for file in files:
        path = folder_path(args.prefix, file.parent.relative_to(root))
        if not path:
            problems.append(f"{file.name}: files at the top level need --prefix")
            continue
        bad = [c for c in path if c in INVALID]
        if bad:
            problems.append(
                f"{path}: folder names can't contain {' '.join(sorted(set(bad)))}",
            )
        if len(path) > MAX_PATH:
            problems.append(f"{path}: folder path is longer than {MAX_PATH} characters")
        folders[path].append(file)
    if problems:
        print("\nThese need fixing before import:")
        print("\n".join(f"  {p}" for p in sorted(set(problems))))
        return 1

    print(f"\n{len(folders)} folder(s) hold files")
    if args.dry_run:
        for path, items in sorted(folders.items()):
            print(f"  {path}  ({len(items)} file(s))")
        return 0

    api = Paperless(args.url, args.token, args.user, args.password)
    existing = api.storage_paths()
    uploaded = skipped = failed = 0
    queued: set[tuple[int, str]] = set()
    for path, items in sorted(folders.items()):
        storage_path = existing.get(path.lower())
        if storage_path is None:
            storage_path = api.create_folder(path)
            existing[path.lower()] = storage_path
            print(f"Created folder {path}")
        for file in items:
            checksum = hashlib.sha256(file.read_bytes()).hexdigest()
            if (storage_path, checksum) in queued or api.has_document(
                checksum,
                storage_path,
            ):
                skipped += 1
                continue
            try:
                api.upload(file, storage_path)
                queued.add((storage_path, checksum))
                uploaded += 1
            except RuntimeError as error:
                failed += 1
                print(f"  ! {error}")
    print(
        f"\nQueued {uploaded} file(s) for processing, skipped {skipped} already "
        f"in their folder, {failed} failed.",
    )
    print("Paperless processes uploads in the background; watch the Tasks page.")
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
