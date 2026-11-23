import hashlib
from http.client import HTTPConnection
import json
from pathlib import Path
import tempfile
import threading
import unittest

from server import Server, Statistics


class UsageTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.now = 1800000000
        self.stats = Statistics(Path(self.directory.name) / "test.sqlite", lambda: self.now)
        self.payload = {"hwid": hashlib.sha256(b"test-installation").hexdigest(),
                        "version": "0.1.10", "platform": "win32"}

    def tearDown(self):
        self.directory.cleanup()

    def test_deduplication_persistence_and_activity(self):
        self.stats.ping(self.payload)
        self.stats.ping({**self.payload, "version": "0.1.11"})
        with self.stats.connect() as db:
            self.assertEqual(db.execute("SELECT ping_count FROM installations").fetchone()[0], 2)
        self.assertEqual(self.stats.snapshot()["total_users"], 1)
        self.assertEqual(self.stats.snapshot()["versions"], {"0.1.11": 1})
        self.now += 2 * 86400
        self.assertEqual(self.stats.snapshot()["active_24h"], 0)
        self.assertEqual(self.stats.snapshot()["active_7d"], 1)
        self.now += 7 * 86400
        self.assertEqual(self.stats.snapshot()["active_7d"], 0)
        self.assertEqual(Statistics(self.stats.database).snapshot()["total_users"], 1)

    def test_validation_and_limits(self):
        for change in ({"hwid": "raw-device"}, {"version": "<script>"}, {"platform": "other"}, {"extra": "no"}):
            with self.assertRaises(ValueError):
                self.stats.ping({**self.payload, **change})
        for _ in range(5):
            self.assertTrue(self.stats.ping(self.payload))
        self.assertFalse(self.stats.ping(self.payload))
        self.now += 61
        self.assertTrue(self.stats.ping(self.payload))
        self.assertNotIn(self.payload["hwid"], json.dumps(self.stats.snapshot()))
        with self.assertRaises(ValueError):
            Server(("0.0.0.0", 0), self.stats)

    def test_real_http_contract(self):
        server = Server(("127.0.0.1", 0), self.stats)
        worker = threading.Thread(target=server.serve_forever, daemon=True)
        worker.start()
        try:
            def request(method, route, body=None, headers=None):
                connection = HTTPConnection("127.0.0.1", server.server_port, timeout=3)
                connection.request(method, route, body, headers or {})
                response = connection.getresponse()
                result = response.status, dict(response.getheaders()), response.read().decode()
                connection.close()
                return result
            self.assertEqual(request("POST", "/api/ping", json.dumps(self.payload),
                                     {"Content-Type": "application/json"})[0], 200)
            self.assertEqual(json.loads(request("GET", "/api/stats")[2])["total_users"], 1)
            status, headers, body = request("GET", "/badge.svg")
            self.assertEqual(status, 200)
            self.assertEqual(headers["Content-Type"], "image/svg+xml")
            self.assertEqual(headers["Cache-Control"], "no-cache, max-age=300")
            self.assertIn("AXHub Users: 1", body)
            self.assertEqual(request("GET", "/")[0], 200)
            self.assertEqual(request("POST", "/api/ping", "{}",
                                     {"Content-Type": "application/json"})[0], 400)
            self.assertEqual(request("POST", "/api/ping", "x")[0], 415)
        finally:
            server.shutdown()
            server.server_close()
            worker.join()


if __name__ == "__main__":
    unittest.main()
