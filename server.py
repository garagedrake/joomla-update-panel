#!/usr/bin/env python3
"""
Joomla Update Panel – Lokal, fristående uppdateringspanel för Joomla 6-sajter.
Kräver inga externa Python-paket (endast standardbiblioteket).
"""

from __future__ import annotations

import concurrent.futures
import datetime
import json
import mimetypes
import os
import re
import secrets
import socket
import ssl
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import webbrowser
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

BASE_DIR = Path(__file__).resolve().parent
PUBLIC_DIR = BASE_DIR / "public"
VERSION_FILE = BASE_DIR / "VERSION"
SITES_FILE = BASE_DIR / "sites.json"
CACHE_FILE = BASE_DIR / "cache.json"
PLUGIN_ZIP = BASE_DIR / "plg_ajax_updatepanel.zip"


def load_app_version() -> str:
    try:
        text = VERSION_FILE.read_text(encoding="utf-8").strip()
        if text:
            return text
    except OSError:
        pass
    return "0.1.0"


APP_VERSION = load_app_version()

HOST = "127.0.0.1"
DEFAULT_PORT = int(os.environ.get("UPDATE_PANEL_PORT", "8765"))
REQUEST_TIMEOUT = 25

FILE_LOCK = threading.Lock()


def read_json(path: Path, default: Any) -> Any:
    with FILE_LOCK:
        if not path.exists():
            return default
        try:
            return json.loads(path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            return default


def write_json(path: Path, data: Any) -> None:
    with FILE_LOCK:
        tmp = path.with_suffix(path.suffix + ".tmp")
        tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
        tmp.replace(path)


def normalize_url(raw_url: str) -> str:
    url = raw_url.strip()
    if not url:
        return ""
    if not url.startswith(("http://", "https://")):
        url = "https://" + url
    parsed = urllib.parse.urlsplit(url)
    path = parsed.path.rstrip("/")
    return urllib.parse.urlunsplit((parsed.scheme, parsed.netloc, path, "", ""))


def normalize_admin_path(raw_path: str) -> str:
    cleaned = (raw_path or "administrator").strip().strip("/")
    return cleaned or "administrator"


def load_sites() -> list[dict[str, Any]]:
    data = read_json(SITES_FILE, [])
    return data if isinstance(data, list) else []


def save_sites(sites: list[dict[str, Any]]) -> None:
    write_json(SITES_FILE, sites)


def load_cache() -> dict[str, Any]:
    data = read_json(CACHE_FILE, {})
    return data if isinstance(data, dict) else {}


def save_cache(cache: dict[str, Any]) -> None:
    write_json(CACHE_FILE, cache)


def check_ssl_days_left(url: str) -> int | None:
    parsed = urllib.parse.urlsplit(url)
    if parsed.scheme != "https" or not parsed.hostname:
        return None
    port = parsed.port or 443
    ctx = ssl.create_default_context()
    try:
        with socket.create_connection((parsed.hostname, port), timeout=6) as sock:
            with ctx.wrap_socket(sock, server_hostname=parsed.hostname) as ssock:
                cert = ssock.getpeercert()
                not_after = cert.get("notAfter") if cert else None
                if not not_after:
                    return None
                expires = datetime.datetime.strptime(
                    not_after, "%b %d %H:%M:%S %Y %Z"
                ).replace(tzinfo=datetime.timezone.utc)
                delta = expires - datetime.datetime.now(datetime.timezone.utc)
                return delta.days
    except Exception:
        return None


def unwrap_joomla_ajax_payload(raw_json: Any) -> dict[str, Any] | None:
    """Handle Joomla JsonResponse wrapping: {success, message, data: [payload]}."""
    if not isinstance(raw_json, dict):
        return None

    # Direct payload (if ever unwrapped)
    if "ok" in raw_json:
        return raw_json

    if raw_json.get("success") is False:
        return {
            "ok": False,
            "error": "joomla_error",
            "message": raw_json.get("message") or "Joomla returnerade ett fel.",
        }

    data = raw_json.get("data")
    if isinstance(data, list):
        for item in data:
            if isinstance(item, dict):
                return item
        if len(data) == 0:
            return {
                "ok": False,
                "error": "plugin_inactive",
                "message": "Pluginen svarade inte. Kontrollera att 'Ajax - Update Panel' är installerad och aktiverad i Joomla.",
            }
    elif isinstance(data, dict):
        return data

    return None


SECURITY_LABELS = {
    4: "critical",
    3: "high",
    2: "moderate",
    1: "low",
    0: "none",
}


def normalize_security_level(raw: Any) -> int:
    if raw is None or raw == "":
        return 0
    if isinstance(raw, (int, float)):
        return max(0, min(4, int(raw)))
    text = str(raw).strip().lower()
    if text.isdigit():
        return max(0, min(4, int(text)))
    return {"critical": 4, "high": 3, "moderate": 2, "medium": 2, "low": 1}.get(text, 0)


def detect_yootheme_fallback(url: str, extensions: list[dict[str, Any]]) -> dict[str, Any] | None:
    """Fallback YOOtheme Pro version check for sites still running plugin v0.1.0."""
    installed = False
    current_version: str | None = None
    update_available = False
    new_version: str | None = None
    infourl: str | None = None
    security_level = 0

    for ext in extensions:
        el = str(ext.get("element") or "").strip().lower()
        if el in ("pkg_yootheme", "yootheme"):
            installed = True
            cur = str(ext.get("current_version") or "").strip()
            if cur and cur != "?":
                current_version = cur
            nxt = str(ext.get("new_version") or "").strip()
            if nxt:
                update_available = True
                new_version = nxt
                infourl = ext.get("infourl") or infourl
            security_level = max(security_level, normalize_security_level(ext.get("security_level", 0)))

    if not current_version and url:
        ua = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
        # 1. Try public templateDetails.xml (fast, ~3 KB)
        try:
            req = urllib.request.Request(
                f"{url}/templates/yootheme/templateDetails.xml",
                headers={"User-Agent": ua},
            )
            with urllib.request.urlopen(req, timeout=5) as resp:
                xml_text = resp.read(30_000).decode("utf-8", errors="ignore")
                m = re.search(r"<version>\s*([^<\s]+)\s*</version>", xml_text, re.I)
                if m:
                    installed = True
                    current_version = m.group(1).strip()
        except Exception:
            pass

        # 2. Fallback: inspect YOOtheme asset query string on homepage (e.g. theme.js?5.0.60)
        if not current_version:
            try:
                req = urllib.request.Request(f"{url}/", headers={"User-Agent": ua})
                with urllib.request.urlopen(req, timeout=6) as resp:
                    html_chunk = resp.read(80_000).decode("utf-8", errors="ignore")
                    m = re.search(
                        r"/templates/yootheme/[^\"'\s>]+\.(?:js|css)\?(\d+\.\d+\.\d+(?:[-.\w]*)?)",
                        html_chunk,
                        re.I,
                    )
                    if m:
                        installed = True
                        current_version = m.group(1).strip()
            except Exception:
                pass

    if not installed and not current_version:
        return None

    return {
        "installed": installed,
        "current_version": current_version,
        "update_available": update_available,
        "new_version": new_version,
        "infourl": infourl,
        "security_level": security_level,
        "security_label": SECURITY_LABELS[security_level],
        "source": "fallback",
    }


def make_demo_sites_and_cache() -> tuple[list[dict[str, Any]], dict[str, Any]]:
    now_iso = datetime.datetime.now(datetime.timezone.utc).isoformat()
    demo_specs = [
        (
            "demo-kusten",
            "Kustens Snickeri",
            "https://demo-kustenssnickeri.example.se",
            {
                "status": "updates",
                "http_status": 200,
                "site_name": "Kustens Snickeri",
                "php_version": "8.3.14",
                "plugin_version": APP_VERSION,
                "warning": None,
                "core": {
                    "current_version": "6.0.4",
                    "update_available": True,
                    "new_version": "6.1.4",
                    "infourl": "https://developer.joomla.org/security-centre.html",
                    "security_level": 4,
                    "security_label": "critical",
                },
                "yootheme": {
                    "installed": True,
                    "current_version": "5.0.59",
                    "update_available": True,
                    "new_version": "5.0.60",
                    "infourl": None,
                    "security_level": 4,
                    "security_label": "critical",
                    "source": "plugin",
                },
                "auto_update": {
                    "enabled": False,
                    "state": "disabled",
                    "register_status": 0,
                    "updatesource": "default",
                    "minimum_stability": 4,
                },
                "extensions": [
                    {
                        "extension_id": 4001,
                        "name": "OSMap Pro",
                        "element": "pkg_osmap",
                        "type": "package",
                        "folder": "",
                        "current_version": "5.0.17",
                        "new_version": "5.1.0",
                        "infourl": None,
                        "security_level": 0,
                        "security_label": "none",
                    }
                ],
                "max_security_level": 4,
                "max_security_label": "critical",
                "total_updates": 2,
                "ssl_days_left": 9,
                "checked_at": now_iso,
            },
        ),
        (
            "demo-nordic",
            "Nordic Café AB",
            "https://demo-nordiccafe.example.se",
            {
                "status": "updates",
                "http_status": 200,
                "site_name": "Nordic Café AB",
                "php_version": "8.4.5",
                "plugin_version": APP_VERSION,
                "warning": None,
                "core": {
                    "current_version": "6.1.2",
                    "update_available": True,
                    "new_version": "6.1.4",
                    "infourl": "https://www.joomla.org/announcements.html",
                    "security_level": 2,
                    "security_label": "moderate",
                },
                "yootheme": {
                    "installed": True,
                    "current_version": "4.5.2",
                    "update_available": True,
                    "new_version": "4.5.6",
                    "infourl": None,
                    "security_level": 0,
                    "security_label": "none",
                    "source": "plugin",
                },
                "auto_update": {
                    "enabled": True,
                    "state": "pending",
                    "register_status": 1,
                    "updatesource": "default",
                    "minimum_stability": 4,
                },
                "extensions": [
                    {
                        "extension_id": 1003,
                        "name": "JCE Editor Pro",
                        "element": "pkg_jce",
                        "type": "package",
                        "folder": "",
                        "current_version": "2.9.81",
                        "new_version": "2.9.84",
                        "infourl": "https://www.joomlacontenteditor.net/news",
                        "security_level": 3,
                        "security_label": "high",
                    },
                    {
                        "extension_id": 1001,
                        "name": "Akeeba Backup Professional",
                        "element": "pkg_akeebabackup",
                        "type": "package",
                        "folder": "",
                        "current_version": "10.0.1",
                        "new_version": "10.0.3",
                        "infourl": None,
                        "security_level": 1,
                        "security_label": "low",
                    },
                    {
                        "extension_id": 1002,
                        "name": "YOOtheme Pro",
                        "element": "pkg_yootheme",
                        "type": "package",
                        "folder": "",
                        "current_version": "4.5.2",
                        "new_version": "4.5.6",
                        "infourl": None,
                        "security_level": 0,
                        "security_label": "none",
                    },
                ],
                "max_security_level": 3,
                "max_security_label": "high",
                "total_updates": 4,
                "ssl_days_left": 64,
                "checked_at": now_iso,
            },
        ),
        (
            "demo-sodra",
            "Södra Måleri",
            "https://demo-sodramaleri.example.se",
            {
                "status": "updates",
                "http_status": 200,
                "site_name": "Södra Måleri",
                "php_version": "8.4.5",
                "plugin_version": APP_VERSION,
                "warning": None,
                "core": {
                    "current_version": "6.1.4",
                    "update_available": False,
                    "new_version": None,
                    "infourl": None,
                    "security_level": 0,
                    "security_label": "none",
                },
                "yootheme": {
                    "installed": True,
                    "current_version": "5.0.60",
                    "update_available": False,
                    "new_version": None,
                    "infourl": None,
                    "security_level": 0,
                    "security_label": "none",
                    "source": "plugin",
                },
                "auto_update": {
                    "enabled": True,
                    "state": "active",
                    "register_status": 2,
                    "updatesource": "default",
                    "minimum_stability": 4,
                },
                "extensions": [
                    {
                        "extension_id": 2001,
                        "name": "RSForm! Pro",
                        "element": "com_rsform",
                        "type": "component",
                        "folder": "",
                        "current_version": "3.3.9",
                        "new_version": "3.3.12",
                        "infourl": None,
                        "security_level": 2,
                        "security_label": "moderate",
                    },
                    {
                        "extension_id": 2002,
                        "name": "Regular Labs Cache Cleaner",
                        "element": "pkg_cachecleaner",
                        "type": "package",
                        "folder": "",
                        "current_version": "9.5.0",
                        "new_version": "9.6.1",
                        "infourl": None,
                        "security_level": 0,
                        "security_label": "none",
                    },
                ],
                "max_security_level": 2,
                "max_security_label": "moderate",
                "total_updates": 2,
                "ssl_days_left": 51,
                "checked_at": now_iso,
            },
        ),
        (
            "demo-golf",
            "Västerviks Golfklubb",
            "https://demo-vgk.example.se",
            {
                "status": "updates",
                "http_status": 200,
                "site_name": "Västerviks Golfklubb",
                "php_version": "8.3.14",
                "plugin_version": APP_VERSION,
                "warning": None,
                "core": {
                    "current_version": "6.1.4",
                    "update_available": False,
                    "new_version": None,
                    "infourl": None,
                    "security_level": 0,
                    "security_label": "none",
                },
                "yootheme": {
                    "installed": False,
                    "current_version": None,
                    "update_available": False,
                    "new_version": None,
                    "infourl": None,
                    "security_level": 0,
                    "security_label": "none",
                    "source": "plugin",
                },
                "auto_update": {
                    "enabled": True,
                    "state": "active",
                    "register_status": 2,
                    "updatesource": "default",
                    "minimum_stability": 4,
                },
                "extensions": [
                    {
                        "extension_id": 5001,
                        "name": "JEvents",
                        "element": "pkg_jevents",
                        "type": "package",
                        "folder": "",
                        "current_version": "3.6.82",
                        "new_version": "3.6.84",
                        "infourl": None,
                        "security_level": 0,
                        "security_label": "none",
                    }
                ],
                "max_security_level": 0,
                "max_security_label": "none",
                "total_updates": 1,
                "ssl_days_left": 42,
                "checked_at": now_iso,
            },
        ),
        (
            "demo-kronan",
            "Bageri Kronan",
            "https://demo-bagerikronan.example.se",
            {
                "status": "ok",
                "http_status": 200,
                "site_name": "Bageri Kronan",
                "php_version": "8.4.5",
                "plugin_version": APP_VERSION,
                "warning": None,
                "core": {
                    "current_version": "6.1.4",
                    "update_available": False,
                    "new_version": None,
                    "infourl": None,
                    "security_level": 0,
                    "security_label": "none",
                },
                "yootheme": {
                    "installed": True,
                    "current_version": "5.0.60",
                    "update_available": False,
                    "new_version": None,
                    "infourl": None,
                    "security_level": 0,
                    "security_label": "none",
                    "source": "plugin",
                },
                "auto_update": {
                    "enabled": True,
                    "state": "active",
                    "register_status": 2,
                    "updatesource": "default",
                    "minimum_stability": 4,
                },
                "extensions": [],
                "max_security_level": 0,
                "max_security_label": "none",
                "total_updates": 0,
                "ssl_days_left": 78,
                "checked_at": now_iso,
            },
        ),
        (
            "demo-fel",
            "Äldre Kundsajt (Feltest)",
            "https://demo-fel.example.se",
            {
                "status": "error",
                "http_status": 403,
                "error": "Åtkomst nekad (403). Kontrollera att den hemliga nyckeln och ev. IP-spärr matchar pluginen i Joomla.",
                "max_security_level": 0,
                "max_security_label": "none",
                "ssl_days_left": 83,
                "checked_at": now_iso,
            },
        ),
    ]

    demo_sites = []
    demo_cache = {}
    for sid, name, url, check_data in demo_specs:
        demo_sites.append(
            {
                "id": sid,
                "name": name,
                "url": url,
                "key": "demo-nyckel-endast-test",
                "admin_path": "administrator",
                "demo": True,
            }
        )
        demo_cache[sid] = check_data

    return demo_sites, demo_cache


def check_single_site(site: dict[str, Any]) -> dict[str, Any]:
    now_iso = datetime.datetime.now(datetime.timezone.utc).isoformat()

    if site.get("demo"):
        time.sleep(0.25)
        _, demo_cache = make_demo_sites_and_cache()
        result = dict(
            demo_cache.get(
                site.get("id", ""),
                {
                    "status": "ok",
                    "http_status": 200,
                    "site_name": site.get("name", "Demo"),
                    "php_version": "8.4.5",
                    "plugin_version": APP_VERSION,
                    "core": {
                        "current_version": "6.1.2",
                        "update_available": False,
                        "new_version": None,
                        "infourl": None,
                    },
                    "extensions": [],
                    "total_updates": 0,
                    "ssl_days_left": 60,
                },
            )
        )
        result["checked_at"] = now_iso
        return result

    url = normalize_url(site.get("url", ""))
    key = (site.get("key") or "").strip()

    if not url:
        return {
            "status": "error",
            "error": "Sajten saknar webbadress.",
            "checked_at": now_iso,
        }

    endpoint = f"{url}/index.php?option=com_ajax&plugin=updatepanel&group=ajax&format=json"
    body = urllib.parse.urlencode({"key": key, "refresh": "1"}).encode("utf-8")

    headers = {
        "User-Agent": f"JoomlaUpdatePanel/{APP_VERSION}",
        "Accept": "application/json",
        "Content-Type": "application/x-www-form-urlencoded; charset=utf-8",
        "X-UpdatePanel-Key": key,
        "X-Requested-With": "XMLHttpRequest",
    }

    req = urllib.request.Request(endpoint, data=body, headers=headers, method="POST")
    ssl_days = check_ssl_days_left(url)

    try:
        with urllib.request.urlopen(req, timeout=REQUEST_TIMEOUT) as resp:
            raw_bytes = resp.read()
            http_status = resp.status
    except urllib.error.HTTPError as e:
        raw_bytes = b""
        try:
            raw_bytes = e.read()
        except Exception:
            pass

        parsed_err = None
        if raw_bytes:
            try:
                parsed_err = unwrap_joomla_ajax_payload(
                    json.loads(raw_bytes.decode("utf-8", errors="replace").lstrip("\ufeff"))
                )
            except Exception:
                parsed_err = None

        if parsed_err and parsed_err.get("message"):
            msg = parsed_err["message"]
        elif e.code in (401, 403):
            msg = "Åtkomst nekad (403). Kontrollera att den hemliga nyckeln och ev. IP-spärr matchar pluginen i Joomla."
        elif e.code == 404:
            msg = "Adressen gav 404 – kontrollera att URL:en går till Joomla-installationens rot."
        else:
            msg = f"Sidan svarade med HTTP {e.code}."

        return {
            "status": "error",
            "http_status": e.code,
            "error": msg,
            "ssl_days_left": ssl_days,
            "checked_at": now_iso,
        }
    except urllib.error.URLError as e:
        reason = str(e.reason)
        if "CERTIFICATE_VERIFY_FAILED" in reason:
            msg = "SSL-certifikatet kunde inte verifieras."
        elif "timed out" in reason.lower():
            msg = "Tidsgränsen överskreds – sidan svarade inte inom 25 sekunder."
        else:
            msg = f"Kunde inte nå sidan ({reason})."
        return {
            "status": "error",
            "error": msg,
            "ssl_days_left": ssl_days,
            "checked_at": now_iso,
        }
    except Exception as e:
        return {
            "status": "error",
            "error": f"Oväntat fel: {e}",
            "ssl_days_left": ssl_days,
            "checked_at": now_iso,
        }

    text = raw_bytes.decode("utf-8", errors="replace").lstrip("\ufeff").strip()
    try:
        raw_json = json.loads(text)
    except json.JSONDecodeError:
        return {
            "status": "error",
            "http_status": http_status,
            "error": "Sidan svarade inte med JSON. Kontrollera URL:en, pluginen eller om sidan ligger bakom ett lösenord/underhållsläge.",
            "ssl_days_left": ssl_days,
            "checked_at": now_iso,
        }

    payload = unwrap_joomla_ajax_payload(raw_json)
    if not payload:
        return {
            "status": "error",
            "http_status": http_status,
            "error": "Oväntat svar från Joomla. Kontrollera att 'Ajax - Update Panel' är aktiverad.",
            "ssl_days_left": ssl_days,
            "checked_at": now_iso,
        }

    if payload.get("ok") is not True:
        return {
            "status": "error",
            "http_status": http_status,
            "error": payload.get("message") or "Okänt fel från pluginen.",
            "ssl_days_left": ssl_days,
            "checked_at": now_iso,
        }

    core = dict(payload.get("core") or {})
    core_sec = normalize_security_level(core.get("security_level", core.get("security", 0)))
    core["security_level"] = core_sec
    core["security_label"] = SECURITY_LABELS[core_sec]

    raw_extensions = payload.get("extensions") or []
    extensions = []
    max_sec = core_sec if core.get("update_available") else 0
    for ext in raw_extensions:
        if not isinstance(ext, dict):
            continue
        item = dict(ext)
        ext_sec = normalize_security_level(item.get("security_level", item.get("security", 0)))
        item["security_level"] = ext_sec
        item["security_label"] = SECURITY_LABELS[ext_sec]
        if ext_sec > max_sec:
            max_sec = ext_sec
        extensions.append(item)

    extensions.sort(key=lambda x: (-x["security_level"], str(x.get("name", "")).lower()))
    total_updates = (1 if core.get("update_available") else 0) + len(extensions)

    raw_auto = payload.get("auto_update")
    auto_update = None
    if isinstance(raw_auto, dict):
        auto_update = {
            "enabled": raw_auto.get("enabled"),
            "state": str(raw_auto.get("state") or "unknown"),
            "register_status": raw_auto.get("register_status"),
            "updatesource": raw_auto.get("updatesource"),
            "minimum_stability": raw_auto.get("minimum_stability"),
        }

    raw_yt = payload.get("yootheme")
    yootheme: dict[str, Any] | None = None
    if isinstance(raw_yt, dict):
        yt_sec = normalize_security_level(raw_yt.get("security_level", 0))
        yootheme = {
            "installed": bool(raw_yt.get("installed")),
            "current_version": raw_yt.get("current_version") or None,
            "update_available": bool(raw_yt.get("update_available")),
            "new_version": raw_yt.get("new_version") or None,
            "infourl": raw_yt.get("infourl") or None,
            "security_level": yt_sec,
            "security_label": SECURITY_LABELS[yt_sec],
            "source": "plugin",
        }
    else:
        yootheme = detect_yootheme_fallback(url, extensions)

    return {
        "status": "updates" if total_updates > 0 else "ok",
        "http_status": http_status,
        "site_name": payload.get("site_name") or "",
        "php_version": payload.get("php_version") or "",
        "plugin_version": payload.get("plugin_version") or "",
        "warning": payload.get("warning"),
        "core": core,
        "yootheme": yootheme,
        "auto_update": auto_update,
        "extensions": extensions,
        "max_security_level": max_sec,
        "max_security_label": SECURITY_LABELS[max_sec],
        "total_updates": total_updates,
        "ssl_days_left": ssl_days,
        "checked_at": now_iso,
    }


def enrich_sites(sites: list[dict[str, Any]], cache: dict[str, Any]) -> list[dict[str, Any]]:
    result = []
    for site in sites:
        item = dict(site)
        item["last_check"] = cache.get(site["id"])
        result.append(item)
    return result


class PanelHandler(BaseHTTPRequestHandler):
    server_version = f"JoomlaUpdatePanel/{APP_VERSION}"

    def log_message(self, format: str, *args: Any) -> None:
        # Keep console clean; only print errors if needed
        pass

    def _send_json(self, data: Any, status: int = HTTPStatus.OK) -> None:
        encoded = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(encoded)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(encoded)

    def _read_body_json(self) -> dict[str, Any]:
        length = int(self.headers.get("Content-Length", "0"))
        if length <= 0 or length > 1_000_000:
            return {}
        raw = self.rfile.read(length)
        try:
            parsed = json.loads(raw.decode("utf-8"))
            return parsed if isinstance(parsed, dict) else {}
        except Exception:
            return {}

    def _serve_static(self, rel_path: str) -> None:
        if rel_path in ("", "/"):
            rel_path = "index.html"
        rel_path = rel_path.lstrip("/")
        target = (PUBLIC_DIR / rel_path).resolve()
        if not str(target).startswith(str(PUBLIC_DIR.resolve())) or not target.is_file():
            self.send_error(HTTPStatus.NOT_FOUND, "Filen hittades inte")
            return

        content_type, _ = mimetypes.guess_type(str(target))
        if not content_type:
            content_type = "application/octet-stream"
        if content_type.startswith(("text/", "application/javascript")):
            content_type += "; charset=utf-8"

        data = target.read_bytes()
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self) -> None:
        parsed = urllib.parse.urlsplit(self.path)
        path = parsed.path

        if path == "/api/sites":
            self._send_json({"version": APP_VERSION, "sites": enrich_sites(load_sites(), load_cache())})
            return

        if path == "/api/generate-key":
            self._send_json({"key": secrets.token_urlsafe(24)})
            return

        if path == "/api/plugin-zip":
            if not PLUGIN_ZIP.is_file():
                self._send_json(
                    {"error": "Pluginens ZIP-fil saknas lokalt. Kör 'python scripts/build_plugin.py --copy-to-root'."},
                    HTTPStatus.NOT_FOUND,
                )
                return
            data = PLUGIN_ZIP.read_bytes()
            self.send_response(HTTPStatus.OK)
            self.send_header("Content-Type", "application/zip")
            self.send_header(
                "Content-Disposition", 'attachment; filename="plg_ajax_updatepanel.zip"'
            )
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            return

        self._serve_static(path)

    def do_POST(self) -> None:
        parsed = urllib.parse.urlsplit(self.path)
        path = parsed.path

        if path == "/api/sites":
            body = self._read_body_json()
            name = str(body.get("name", "")).strip()
            url = normalize_url(str(body.get("url", "")))
            key = str(body.get("key", "")).strip()
            admin_path = normalize_admin_path(str(body.get("admin_path", "administrator")))

            if not name or not url or not key:
                self._send_json(
                    {"error": "Namn, webbadress och hemlig nyckel måste fyllas i."},
                    HTTPStatus.BAD_REQUEST,
                )
                return

            sites = load_sites()
            new_site = {
                "id": secrets.token_hex(8),
                "name": name,
                "url": url,
                "key": key,
                "admin_path": admin_path,
            }
            sites.append(new_site)
            save_sites(sites)
            self._send_json({"site": new_site, "sites": enrich_sites(sites, load_cache())}, HTTPStatus.CREATED)
            return

        if path == "/api/demo/load":
            sites = load_sites()
            cache = load_cache()
            demo_sites, demo_cache = make_demo_sites_and_cache()
            existing_ids = {s["id"] for s in sites}
            for ds in demo_sites:
                if ds["id"] not in existing_ids:
                    sites.append(ds)
                cache[ds["id"]] = demo_cache[ds["id"]]
            save_sites(sites)
            save_cache(cache)
            self._send_json({"sites": enrich_sites(sites, cache)})
            return

        if path == "/api/demo/clear":
            sites = load_sites()
            cache = load_cache()
            demo_ids = {s["id"] for s in sites if s.get("demo")}
            sites = [s for s in sites if not s.get("demo")]
            for did in demo_ids:
                cache.pop(did, None)
            save_sites(sites)
            save_cache(cache)
            self._send_json({"sites": enrich_sites(sites, cache)})
            return

        if path == "/api/check":
            sites = load_sites()
            cache = load_cache()
            if sites:
                with concurrent.futures.ThreadPoolExecutor(max_workers=min(8, len(sites))) as pool:
                    future_map = {pool.submit(check_single_site, s): s["id"] for s in sites}
                    for fut in concurrent.futures.as_completed(future_map):
                        sid = future_map[fut]
                        try:
                            cache[sid] = fut.result()
                        except Exception as e:
                            cache[sid] = {
                                "status": "error",
                                "error": f"Internt kontrollfel: {e}",
                                "checked_at": datetime.datetime.now(datetime.timezone.utc).isoformat(),
                            }
                save_cache(cache)
            self._send_json({"sites": enrich_sites(sites, cache)})
            return

        if path.startswith("/api/check/"):
            site_id = path.removeprefix("/api/check/").strip("/")
            sites = load_sites()
            target = next((s for s in sites if s["id"] == site_id), None)
            if not target:
                self._send_json({"error": "Sajten hittades inte."}, HTTPStatus.NOT_FOUND)
                return
            result = check_single_site(target)
            cache = load_cache()
            cache[site_id] = result
            save_cache(cache)
            self._send_json({"site_id": site_id, "result": result, "sites": enrich_sites(sites, cache)})
            return

        self.send_error(HTTPStatus.NOT_FOUND)

    def do_PUT(self) -> None:
        parsed = urllib.parse.urlsplit(self.path)
        path = parsed.path

        if path.startswith("/api/sites/"):
            site_id = path.removeprefix("/api/sites/").strip("/")
            body = self._read_body_json()
            name = str(body.get("name", "")).strip()
            url = normalize_url(str(body.get("url", "")))
            key = str(body.get("key", "")).strip()
            admin_path = normalize_admin_path(str(body.get("admin_path", "administrator")))

            if not name or not url or not key:
                self._send_json(
                    {"error": "Namn, webbadress och hemlig nyckel måste fyllas i."},
                    HTTPStatus.BAD_REQUEST,
                )
                return

            sites = load_sites()
            found = False
            for s in sites:
                if s["id"] == site_id:
                    s["name"] = name
                    s["url"] = url
                    s["key"] = key
                    s["admin_path"] = admin_path
                    found = True
                    break

            if not found:
                self._send_json({"error": "Sajten hittades inte."}, HTTPStatus.NOT_FOUND)
                return

            save_sites(sites)
            self._send_json({"sites": enrich_sites(sites, load_cache())})
            return

        self.send_error(HTTPStatus.NOT_FOUND)

    def do_DELETE(self) -> None:
        parsed = urllib.parse.urlsplit(self.path)
        path = parsed.path

        if path.startswith("/api/sites/"):
            site_id = path.removeprefix("/api/sites/").strip("/")
            sites = load_sites()
            new_sites = [s for s in sites if s["id"] != site_id]
            if len(new_sites) == len(sites):
                self._send_json({"error": "Sajten hittades inte."}, HTTPStatus.NOT_FOUND)
                return
            save_sites(new_sites)
            cache = load_cache()
            if site_id in cache:
                del cache[site_id]
                save_cache(cache)
            self._send_json({"sites": enrich_sites(new_sites, cache)})
            return

        self.send_error(HTTPStatus.NOT_FOUND)


def find_available_port(preferred: int) -> int:
    for port in range(preferred, preferred + 20):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            try:
                s.bind((HOST, port))
                return port
            except OSError:
                continue
    return preferred


def main() -> None:
    no_browser = "--no-browser" in sys.argv
    port = find_available_port(DEFAULT_PORT)
    url = f"http://{HOST}:{port}"

    if not SITES_FILE.exists():
        save_sites([])

    server = ThreadingHTTPServer((HOST, port), PanelHandler)

    print("====================================================")
    print("  Joomla Update Panel (Joomla 6)")
    print(f"  Körs lokalt på: {url}")
    print("  Stäng detta fönster (eller tryck Ctrl+C) för att avsluta.")
    print("====================================================")
    sys.stdout.flush()

    if not no_browser:
        threading.Timer(0.6, lambda: webbrowser.open(url)).start()

    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nAvslutar Joomla Update Panel...")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
