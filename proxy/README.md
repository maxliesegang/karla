# TRIAS proxy

A small PHP proxy for KVV's [TRIAS interface](../docs/trias-api.md). It holds the requestor ref,
builds each request from validated parameters and returns the XML gzipped from a shared cache.

## Endpoints

| Endpoint | Parameters | Cache |
| --- | --- | --- |
| `GET /api/stop-events.php` | `stop` (a `de:` ref), `rows` (1–60, default 20), `calls` (`0`/`1`), `kind` (`departure`/`arrival`), `lines` (up to 16 line refs, comma-separated) | 15 s |
| `GET /api/trip-info.php` | `journey` (`JourneyRef`), `day` (`YYYY-MM-DD`) | 15 s |
| `GET /api/locations.php` | `q` (2–60 characters), `rows` (1–20, default 10) | 1 h |
| `GET /api/locations.php` | `box` (`south,west,north,east`; at most three decimals and 0.05° a side), `rows` (1–200, default 200) | 1 day |
| `POST /api/app-open.php` | none; the body must be empty | – |

- `Age` is the reply's time in the cache in seconds; the client adds it to `ResponseTimestamp`.
- Boards are returned without their situation block (`StopEventResponseContext`).
- TRIAS's own errors, such as `ERROR_INVALID_JOURNEY_REF`, pass through as a 200 reply.
- The proxy's errors are JSON (`{"error": "…"}`): 400, 405, 429 (rate limit, with `Retry-After`), 502
  (TRIAS failed) and 503 (no ref configured). They carry no upstream details.
- The rate limit is 1200 upstream requests per minute and client address. Cached replies do not count.
- CORS allows the origins in `ALLOWED_ORIGINS` (`public/lib/trias.php`).

## Local

Needs PHP 8.3+ with curl and zlib, and `TRIAS_REQUESTOR_REF` in `.env.local`.

```bash
npm run proxy                              # http://localhost:8080
VITE_TRIAS_PROXY_URL=/api/ npm run dev     # the app, reading the local proxy
curl 'http://localhost:8080/api/stop-events.php?stop=de:08212:37&rows=5'
```

## Server setup

```text
<app folder>/
  trias-config.php   the requestor ref; copy trias-config.example.php by hand
  cache/             created by the proxy
  analytics/         created by the proxy
  public/            document root, and all the deploy's FTP user can reach
    api/  lib/       lib/ is denied by .htaccess
```

Keep the app folder outside every other domain's webroot. The deploy replaces only `public/`.
`rateLimitPerMinute` in `trias-config.php` changes the rate limit.

## Usage counts

The proxy keeps two daily totals in `analytics/`, by date in `Europe/Berlin`, until someone deletes
them. Read them through the hosting account; neither the website nor the deploy login can.

Neither total stores IP addresses, identifiers, request parameters or exact times. The host's own
access logs are separate: turn them off for `app-open.php` or keep them briefly. The notice in the
app's settings does not replace a hosting privacy notice.

### App opens

`daily-opens.json` maps dates to counts: `{"2026-11-01": 42}`. Production builds send one request per
visible app start. Reloads count again. Not counted: navigation, development builds, station boards,
offline starts, and browsers sending Do Not Track or Global Privacy Control. The number is app
starts, not people, and the origin check does not stop forged requests.

### Proxy metrics

`proxy/YYYY-MM-DD.json` has one entry each for `stop_events`, `trip_info`, `location_search` and
`location_area`:

| Field | Meaning |
| --- | --- |
| `requests` | all requests, including rejected ones |
| `cache_hits` | replies without an upstream call |
| `upstream_requests` | calls to TRIAS |
| `upstream_failures` | transport errors, non-200 replies and replies the proxy rejected |
| `upstream_timeouts` | the timeouts among those failures |
| `responses` | counts by HTTP status |

A TRIAS `ErrorMessage` in a 200 reply is not a failure here. Updates are skipped when the file is
locked or unreadable, so the totals can be too low. They include scripts, development and bots.
