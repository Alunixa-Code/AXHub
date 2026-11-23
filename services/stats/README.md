# AXHub statistics

Public view: <https://axhub-stats.alunixa.art/>

Badge: <https://axhub-stats.alunixa.art/badge.svg>

The Python standard-library service binds exclusively to `127.0.0.1:48817`.
SQLite data lives in `/opt/axhub-stats/data/usage.sqlite3`.
Independent `axhub-stats.service` and `axhub-stats-tunnel.service` units manage
the application and its dedicated Cloudflare connector.
Existing business services, tunnel processes and firewall rules are untouched.

| Route | Contract |
| --- | --- |
| `POST /api/ping` | JSON `{ "hwid": "<64 lowercase SHA-256 hex>", "version": "0.1.10", "platform": "win32" }` |
| `GET /api/stats` | Aggregate total, active 24h/7d, version/platform counts and update time |
| `GET /badge.svg` | SVG badge; `Cache-Control: no-cache, max-age=300` |
| `GET /` | Dark/light statistics dashboard refreshed every minute |

Installation hashes are unique primary keys. Each ping updates the last-seen
time, latest version/platform and ping count, while preserving the first-seen
time. Public endpoints never expose individual installation hashes.
Invalid bodies are rejected, requests are bounded to 2 KiB and basic in-memory
limits apply per Cloudflare client and installation. Addresses are never stored
in the database or access logs.

The application runs as the restricted `axhub-stats` system user with write
access only to its own data directory. Its connector token is provisioned
separately as `/opt/axhub-stats/tunnel.token`, is excluded from Git and is not
part of client packages. Cloudflare ingress maps only the statistics hostname
to the loopback listener, followed by an HTTP 404 fallback.

Install the supplied service units only for this isolated deployment. Use the
account's existing `cloudflared` binary; do not replace or restart other
connectors. Cloudflare DNS is a proxied CNAME to the dedicated tunnel, and a
hostname-scoped cache rule preserves live counts and origin cache headers.

```powershell
python -B services/stats/test_server.py
```

To stop this deployment, stop and disable only `axhub-stats-tunnel.service` and
`axhub-stats.service`. Preserve the SQLite database if counts must be retained.
Connector credentials and account API tokens must be provisioned outside the
repository.
