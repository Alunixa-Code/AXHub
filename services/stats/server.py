"""AXHub installation counts. Standard library only; never stores source addresses."""
import argparse
from collections import OrderedDict
from contextlib import contextmanager
from datetime import datetime, timezone
import html
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import re
import sqlite3
import threading
import time


class Statistics:
    def __init__(self, database, clock=time.time):
        self.database = str(database)
        self.clock = clock
        self.lock = threading.Lock()
        self.limits = OrderedDict()
        with self.connect() as db:
            db.execute("PRAGMA journal_mode=WAL")
            db.execute("""CREATE TABLE IF NOT EXISTS installations (
                hwid TEXT PRIMARY KEY, first_seen INTEGER NOT NULL,
                last_seen INTEGER NOT NULL, version TEXT NOT NULL,
                platform TEXT NOT NULL, ping_count INTEGER NOT NULL DEFAULT 1)""")
            db.execute("CREATE INDEX IF NOT EXISTS last_seen_idx ON installations(last_seen)")

    @contextmanager
    def connect(self):
        connection = sqlite3.connect(self.database, timeout=5)
        try:
            with connection:
                yield connection
        finally:
            connection.close()

    def allow(self, key, maximum=30, period=60):
        now = self.clock()
        with self.lock:
            start, count = self.limits.pop(key, (now, 0))
            if now - start >= period:
                start, count = now, 0
            self.limits[key] = (start, count + 1)
            while len(self.limits) > 10000:
                self.limits.popitem(last=False)
            return count < maximum

    def ping(self, data):
        if not isinstance(data, dict) or set(data) != {"hwid", "version", "platform"}:
            raise ValueError("Expected hwid, version and platform")
        hwid, version, platform = (data.get(key) for key in ("hwid", "version", "platform"))
        if not isinstance(hwid, str) or not re.fullmatch(r"[a-f0-9]{64}", hwid):
            raise ValueError("Invalid installation hash")
        if not isinstance(version, str) or not re.fullmatch(r"\d{1,5}\.\d{1,5}\.\d{1,5}(?:-[A-Za-z0-9.-]{1,40})?", version):
            raise ValueError("Invalid version")
        if platform not in ("win32", "darwin", "linux"):
            raise ValueError("Invalid platform")
        if not self.allow("installation:" + hwid, maximum=5):
            return False
        now = int(self.clock())
        with self.connect() as db:
            db.execute("""INSERT INTO installations(hwid,first_seen,last_seen,version,platform)
                VALUES(?,?,?,?,?) ON CONFLICT(hwid) DO UPDATE SET
                last_seen=excluded.last_seen,version=excluded.version,
                platform=excluded.platform,ping_count=installations.ping_count+1""",
                       (hwid, now, now, version, platform))
        return True

    def snapshot(self):
        now = int(self.clock())
        with self.connect() as db:
            total, day, week = db.execute("""SELECT COUNT(*),
                COALESCE(SUM(last_seen>=?),0),COALESCE(SUM(last_seen>=?),0)
                FROM installations""", (now - 86400, now - 7 * 86400)).fetchone()
            versions = dict(db.execute("SELECT version,COUNT(*) FROM installations GROUP BY version ORDER BY COUNT(*) DESC"))
            platforms = dict(db.execute("SELECT platform,COUNT(*) FROM installations GROUP BY platform ORDER BY COUNT(*) DESC"))
        return {"total_users": total, "active_24h": day, "active_7d": week,
                "versions": versions, "platforms": platforms,
                "updated_at": datetime.fromtimestamp(now, timezone.utc).isoformat()}


def dashboard(stats):
    def rows(values):
        return "".join(f"<tr><td>{html.escape(name)}</td><td>{count:,}</td></tr>"
                       for name, count in values.items()) or "<tr><td>No installations yet</td><td>0</td></tr>"
    return f"""<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="refresh" content="60"><title>AXHub · Usage</title>
<style>:root{{color-scheme:light dark;font:16px/1.6 system-ui,sans-serif;background:light-dark(#fafafa,#181818);color:light-dark(#252525,#eee)}}
body{{max-width:800px;margin:8vh auto;padding:24px}}h1{{font-size:28px;letter-spacing:-.6px}}
.counts{{display:flex;gap:32px;flex-wrap:wrap;margin:32px 0}}.counts strong{{display:block;font-size:36px;line-height:1.3}}
.counts span,footer,p{{color:light-dark(#666,#aaa)}}table{{width:100%;border-collapse:collapse;margin:16px 0 32px}}
td,th{{text-align:left;padding:12px 0;border-bottom:1px solid light-dark(#ddd,#383838)}}td:last-child{{text-align:right}}
a{{color:inherit}}footer{{font-size:13px}}</style>
<h1>AXHub · Usage</h1><p>Anonymous installation counts, updated every minute.</p>
<div class="counts"><div><strong>{stats['total_users']:,}</strong><span>Unique installations</span></div>
<div><strong>{stats['active_24h']:,}</strong><span>Active · 24 hours</span></div>
<div><strong>{stats['active_7d']:,}</strong><span>Active · 7 days</span></div></div>
<h2>Versions</h2><table>{rows(stats['versions'])}</table>
<h2>Platforms</h2><table>{rows(stats['platforms'])}</table>
<footer>Only an application-scoped SHA-256 installation hash, version and platform are stored.
No accounts, API keys or conversations. <a href="/api/stats">JSON</a> · <a href="/badge.svg">Badge</a>
<br>Updated {html.escape(stats['updated_at'])}</footer></html>"""


def badge(count):
    value = f"{count:,}"
    right = max(48, len(value) * 8 + 20)
    return f"""<svg xmlns="http://www.w3.org/2000/svg" width="{108 + right}" height="24"
role="img" aria-label="AXHub Users: {value}"><title>AXHub Users: {value}</title>
<clipPath id="r"><rect width="100%" height="24" rx="5"/></clipPath>
<g clip-path="url(#r)"><path fill="#343840" d="M0 0h108v24H0z"/>
<path fill="#336de8" d="M108 0h{right}v24H108z"/></g>
<g fill="#fff" text-anchor="middle" font-family="Verdana,sans-serif" font-size="11">
<text x="54" y="16">AXHub Users</text><text x="{108 + right / 2}" y="16">{value}</text></g></svg>"""


class Server(ThreadingHTTPServer):
    daemon_threads = True
    request_queue_size = 32

    def __init__(self, address, statistics):
        if address[0] != "127.0.0.1":
            raise ValueError("The statistics service must bind to IPv4 loopback")
        self.statistics = statistics
        super().__init__(address, Handler)

    def get_request(self):
        connection, address = super().get_request()
        connection.settimeout(5)
        return connection, address


class Handler(BaseHTTPRequestHandler):
    server_version = "AXHubStats"
    sys_version = ""

    def log_message(self, *_args):
        pass

    def respond(self, status, body, kind="application/json; charset=utf-8", cache="no-store"):
        encoded = body.encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(encoded)))
        self.send_header("Cache-Control", cache)
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; frame-ancestors 'none'; base-uri 'none'")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(encoded)

    def do_GET(self):
        route = self.path.split("?", 1)[0]
        if route not in ("/", "/api/stats", "/badge.svg"):
            self.respond(404, '{"error":"Not found"}')
            return
        stats = self.server.statistics.snapshot()
        if route == "/":
            self.respond(200, dashboard(stats), "text/html; charset=utf-8")
        elif route == "/badge.svg":
            self.respond(200, badge(stats["total_users"]), "image/svg+xml", "no-cache, max-age=300")
        else:
            self.respond(200, json.dumps(stats))

    do_HEAD = do_GET

    def do_POST(self):
        self.close_connection = True
        if self.path != "/api/ping":
            self.respond(404, '{"error":"Not found"}')
            return
        # Only the local connector can reach this listener. No address is persisted.
        address = self.headers.get("CF-Connecting-IP", self.client_address[0])[:128]
        if not self.server.statistics.allow("peer:" + address):
            self.send_limited()
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if not 0 < length <= 2048 or self.headers.get("Transfer-Encoding"):
                self.respond(413, '{"error":"Invalid body size"}')
                return
            if self.headers.get_content_type() != "application/json":
                self.respond(415, '{"error":"Expected application/json"}')
                return
            data = json.loads(self.rfile.read(length))
            if not self.server.statistics.ping(data):
                self.send_limited()
                return
            self.respond(200, '{"ok":true}')
        except (ValueError, UnicodeError):
            self.respond(400, '{"error":"Invalid ping"}')
        except sqlite3.Error:
            self.respond(503, '{"error":"Temporarily unavailable"}')

    def send_limited(self):
        self.respond(429, '{"error":"Too many requests"}')


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=48817)
    parser.add_argument("--database", default="/opt/axhub-stats/data/usage.sqlite3")
    args = parser.parse_args()
    Path(args.database).parent.mkdir(parents=True, exist_ok=True)
    Server(("127.0.0.1", args.port), Statistics(args.database)).serve_forever()
