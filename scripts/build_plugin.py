#!/usr/bin/env python3
"""
Deterministic builder for plg_ajax_updatepanel.zip and Joomla 6 update.xml.

Used both locally and by .github/workflows/release.yml so local test builds
and GitHub Releases produce identical artifacts.
"""

from __future__ import annotations

import argparse
import hashlib
import re
import sys
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path

SEMVER_RE = re.compile(
    r"^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)"
    r"(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?"
    r"(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$"
)

ROOT = Path(__file__).resolve().parent.parent
PLUGIN_DIR = ROOT / "plugin"
VERSION_FILE = ROOT / "VERSION"
DEFAULT_REPO = "garagedrake/joomla-update-panel"
ZIP_FILENAME = "plg_ajax_updatepanel.zip"


def validate_semver(version: str) -> str:
    cleaned = version.strip()
    if cleaned.startswith("v"):
        cleaned = cleaned[1:]
    if not SEMVER_RE.match(cleaned):
        raise ValueError(
            f"Ogiltig SemVer-version: {version!r}. Förväntat format t.ex. 0.1.0 eller 0.1.0-beta.1"
        )
    return cleaned


def patch_version_in_text(rel_posix: str, content: str, version: str) -> str:
    if rel_posix == "updatepanel.xml":
        updated, count = re.subn(
            r"(<version>)([^<]+)(</version>)",
            rf"\g<1>{version}\g<3>",
            content,
            count=1,
        )
        if count != 1:
            raise RuntimeError("Kunde inte uppdatera <version> i plugin/updatepanel.xml")
        return updated

    if rel_posix == "src/Extension/UpdatePanel.php":
        updated, count = re.subn(
            r"(private const PLUGIN_VERSION = ')([^']+)(';)",
            rf"\g<1>{version}\g<3>",
            content,
            count=1,
        )
        if count != 1:
            raise RuntimeError("Kunde inte uppdatera PLUGIN_VERSION i UpdatePanel.php")
        return updated

    return content


def build_zip(version: str, out_zip: Path, sync_source: bool = False) -> str:
    out_zip.parent.mkdir(parents=True, exist_ok=True)

    with zipfile.ZipFile(out_zip, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for file_path in sorted(PLUGIN_DIR.rglob("*")):
            if not file_path.is_file():
                continue
            rel_posix = file_path.relative_to(PLUGIN_DIR).as_posix()
            raw = file_path.read_text(encoding="utf-8")
            patched = patch_version_in_text(rel_posix, raw, version)

            if sync_source and patched != raw:
                file_path.write_text(patched, encoding="utf-8")

            if rel_posix == "updatepanel.xml":
                ET.fromstring(patched)

            # Use fixed timestamp for deterministic zip output
            info = zipfile.ZipInfo(filename=rel_posix, date_time=(2026, 1, 1, 0, 0, 0))
            info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = 0o644 << 16
            zf.writestr(info, patched.encode("utf-8"))

    sha256 = hashlib.sha256(out_zip.read_bytes()).hexdigest()
    return sha256


def render_update_xml(version: str, sha256: str, repo: str) -> str:
    tag = f"v{version}"
    xml_text = f"""<?xml version="1.0" encoding="utf-8"?>
<updates>
    <update>
        <name>Ajax - Update Panel</name>
        <description>Read-only Joomla 6 plugin for Joomla Update Panel.</description>
        <element>updatepanel</element>
        <type>plugin</type>
        <folder>ajax</folder>
        <client>site</client>
        <version>{version}</version>
        <infourl title="Release Notes">https://github.com/{repo}/releases/tag/{tag}</infourl>
        <downloads>
            <downloadurl type="full" format="zip">https://github.com/{repo}/releases/download/{tag}/{ZIP_FILENAME}</downloadurl>
        </downloads>
        <sha256>{sha256}</sha256>
        <tags>
            <tag>{"beta" if "-" in version else "stable"}</tag>
        </tags>
        <maintainer>garagedrake</maintainer>
        <maintainerurl>https://github.com/{repo}</maintainerurl>
        <targetplatform name="joomla" version="6\\..*"/>
        <php_minimum>8.3</php_minimum>
    </update>
</updates>
"""
    ET.fromstring(xml_text)
    return xml_text


def read_default_version() -> str:
    if VERSION_FILE.is_file():
        text = VERSION_FILE.read_text(encoding="utf-8").strip()
        if text:
            return text
    tree = ET.parse(PLUGIN_DIR / "updatepanel.xml")
    el = tree.getroot().find("version")
    if el is None or not (el.text or "").strip():
        raise RuntimeError("Saknar version i VERSION och plugin/updatepanel.xml")
    return el.text.strip()


def main() -> None:
    parser = argparse.ArgumentParser(description="Bygg plg_ajax_updatepanel.zip och update.xml")
    parser.add_argument(
        "--version",
        default=None,
        help="SemVer-version (t.ex. 0.1.0). Utelämnas för att läsa från plugin/updatepanel.xml.",
    )
    parser.add_argument(
        "--repo",
        default=DEFAULT_REPO,
        help=f"GitHub-repo i formatet owner/name (standard: {DEFAULT_REPO})",
    )
    parser.add_argument(
        "--out-dir",
        default=str(ROOT / "dist"),
        help="Utdatakatalog för ZIP och update.xml (standard: ./dist)",
    )
    parser.add_argument(
        "--copy-to-root",
        action="store_true",
        help="Kopiera även byggd plg_ajax_updatepanel.zip till projektroten för lokal panel.",
    )
    parser.add_argument(
        "--sync-source",
        action="store_true",
        help="Uppdatera versionsnummer direkt i pluginens källfiler.",
    )
    args = parser.parse_args()

    version = validate_semver(args.version or read_default_version())
    out_dir = Path(args.out_dir).resolve()
    out_zip = out_dir / ZIP_FILENAME
    out_xml = out_dir / "update.xml"

    if args.sync_source:
        VERSION_FILE.write_text(f"{version}\n", encoding="utf-8")

    sha256 = build_zip(version, out_zip, sync_source=args.sync_source)
    xml_text = render_update_xml(version, sha256, args.repo)
    out_xml.write_text(xml_text, encoding="utf-8")

    if args.copy_to_root:
        root_zip = ROOT / ZIP_FILENAME
        root_zip.write_bytes(out_zip.read_bytes())

    print(f"Byggde {out_zip.name} (v{version})")
    print(f"SHA256: {sha256}")
    print(f"Skrev:  {out_xml}")


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(f"FEL: {exc}", file=sys.stderr)
        sys.exit(1)
