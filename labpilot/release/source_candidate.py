#!/usr/bin/env python3
"""Build a deterministic LabPilot source ZIP from a checksum-verified baseline inventory."""
import argparse
import hashlib
import json
from pathlib import Path, PurePosixPath
import stat
import zipfile

HERE = Path(__file__).resolve().parent
SOURCE = HERE.parents[1]
DEFAULT_MANIFEST = HERE / "manifest-040.json"
PREFIX = "LabPilot-source/"


def sha256(path):
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def clean_name(name):
    path = PurePosixPath(name)
    if not name.startswith(PREFIX) or path.as_posix() != name or ".." in path.parts or "\\" in name:
        raise ValueError(f"Unexpected archive name: {name}")
    return name


def build(baseline, output, manifest):
    config = json.loads(manifest.read_text())
    if sha256(baseline) != config["baseline"]["sha256"]:
        raise ValueError("Baseline SHA-256 does not match the version manifest.")
    if output.resolve() == baseline.resolve():
        raise ValueError("Choose a different output file from the baseline.")
    with zipfile.ZipFile(baseline) as original:
        entries = {}
        for entry in original.infolist():
            if entry.is_dir():
                continue
            name = clean_name(entry.filename)
            if name in entries or stat.S_ISLNK(entry.external_attr >> 16):
                raise ValueError(f"Unexpected duplicate or symlink in baseline: {name}")
            entries[name] = bool((entry.external_attr >> 16) & 0o111)
    for relative in config["sourceAdditions"]:
        entries[clean_name(PREFIX + relative)] = False
    contents = {}
    for name, executable in entries.items():
        path = SOURCE / name.removeprefix(PREFIX)
        if path.resolve() != path or not path.is_file():
            raise ValueError(f"Missing source or symlink: {name}")
        contents[name] = (path.read_bytes(), executable)
    # Fixed timestamp, explicit permissions and ZIP_STORED avoid platform compressor variability.
    with zipfile.ZipFile(output, "x", compression=zipfile.ZIP_STORED) as result:
        for name, (data, executable) in sorted(contents.items()):
            entry = zipfile.ZipInfo(name, date_time=(2020, 1, 1, 0, 0, 0))
            entry.create_system = 3
            entry.external_attr = (stat.S_IFREG | (0o755 if executable else 0o644)) << 16
            result.writestr(entry, data)
    return len(contents)


def verify(archive, expected):
    if sha256(archive) != expected.lower():
        raise ValueError("Candidate SHA-256 does not match.")
    with zipfile.ZipFile(archive) as package:
        names = [clean_name(entry.filename) for entry in package.infolist()]
        if names != sorted(set(names)) or package.testzip() is not None:
            raise ValueError("Candidate inventory or ZIP integrity check failed.")
        return len(names)


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    commands = cli.add_subparsers(dest="command", required=True)
    create = commands.add_parser("build")
    create.add_argument("baseline", type=Path)
    create.add_argument("output", type=Path)
    create.add_argument("--manifest", type=Path, default=DEFAULT_MANIFEST)
    check = commands.add_parser("verify")
    check.add_argument("archive", type=Path)
    check.add_argument("sha256")
    args = cli.parse_args()
    if args.command == "build":
        print(f"{build(args.baseline, args.output, args.manifest)} entries, SHA-256 {sha256(args.output)}")
    else:
        print(f"{verify(args.archive, args.sha256)} entries verified")


if __name__ == "__main__":
    main()
