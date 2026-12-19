# Place lookup (geocoding)

## Offline matching by name (all builds)

Most exports have no MAP/LATI/LONG. When the Journey map finds places without coordinates, it loads `gazetteer.tsv` (a GeoNames extract of towns with 1,000+ people, about 3.5 MB compressed) from the app's own static files and matches each place's text in the page: the country from the last part, a state or province if one is named, then the first part that is a town of that name. Nothing is sent anywhere.

- A match is shown on the map and under "Matched by name" with a basis that says where it came from. It is not saved; coordinates from the file or entered by hand always win, and "Assign coordinates" corrects a wrong match.
- When the same name fits places far apart and none is clearly the main one, the place stays in the queue tagged "several places have this name". A bare name with no country or region (`St. Mary's`) is only matched if it is a city of 100,000+ people.
- Not handled: historical names and borders, counties or parishes on their own, spelling variants. Code: `src/core/gazetteer.ts`, tests in `tests/gazetteer.test.ts`. Refresh the data with `node scripts/build-gazetteer.ts`.

## Online lookup (desktop app only)

Recordsift can ask an online service where a place is. This is optional and off by default. It exists only when Recordsift runs as a local server; the browser build has no lookup. With it off, the app makes no lookup requests and everything else works as before, including entering coordinates by hand.

Code: `src/core/geocode.ts` (rules and provider), `src/core/db.ts` (tables), `src/server/route.ts` (endpoints), `web/src/map/ResolutionQueue.tsx`, `web/src/map/geocodePanel.tsx`, `web/src/map/geocodeLookup.tsx` (UI), `tests/geocode.test.ts`, `tests/geocode-http.test.ts`.

## What leaves this computer

One HTTPS GET per lookup, from the Recordsift server process (not the browser), to:

```
https://nominatim.openstreetmap.org/search?q=<query>&format=jsonv2&limit=5&addressdetails=1&accept-language=en
```

- `<query>` is the text in the query box. It starts as the place text from the file, and the user can edit it before sending, for example to drop a farm or house name.
- Headers: `User-Agent: Recordsift/0.1 (+https://github.com/esbuilds/recordsift)` and `Accept: application/json`. No cookies, no referrer, no account, no personal details.
- The service sees the IP address of the computer running Recordsift, as any website would.
- Names, dates, notes, sources, ids and every other part of the tree are never sent.

## When a request is made

All of these must be true:

1. The `geocoding_enabled` setting is on. It is off in a new database, and turning it on sends nothing.
2. The user pressed "Look up" on one place, saw the query, and pressed "Send to OpenStreetMap".
3. The same query has not been answered before. If it has, the cached answer is used and nothing is sent.

There is no batch lookup, no lookup on import, no background refresh and no search-as-you-type.

## Data flow

1. UI: `POST /api/geocode/lookup { placeId, query }`.
2. Server checks the setting, the place and the query (2 to 200 characters), then looks in `geocode_cache`.
3. On a miss the request waits in one process-wide queue (one at a time, at least 1.1 seconds between request starts, at most 5 waiting). The setting is checked again when its turn comes.
4. The URL is checked against a hard-coded allowlist: scheme `https`, host `nominatim.openstreetmap.org`, default port, no credentials. Redirects are treated as errors. Timeout 10 seconds, body limit 256 KB.
5. The body must be a JSON array. Each item is validated; items that fail are dropped. At most 5 candidates are kept, as plain fields only: OSM type and id, display name, type, latitude, longitude, country, country code.
6. The cleaned candidates are stored in `geocode_cache`, including an empty list, so the same query is never repeated. Failures are not cached.
7. The UI lists the candidates. Nothing is saved to the place at this point.
8. Accept: `POST /api/geocode/accept { placeId, query, osmType, osmId }`. The server takes the coordinates from the cache, never from the request, and sets them on the place with `coordSource: "geocoder"` and a basis such as `OpenStreetMap Nominatim lookup. Query: "Cork, Ireland". Match: OSM relation 1001 (Cork, County Cork, Munster, Ireland). Looked up 2026-03-04, accepted by you 2026-03-04.` A place that already has coordinates is not overwritten.
9. Reject: `POST /api/geocode/reject`. The candidate is remembered for that place and left out of later results for it. `POST /api/geocode/restore-rejected` brings rejected candidates back.
10. Undo: `POST /api/geocode/undo { placeId }` removes coordinates that came from a lookup. The decision stays in the history, marked undone. Entering coordinates by hand is always available as a correction.

Accept, reject, restore and undo never make a network request.

## Plausibility check

The last comma-separated part of the original place text (for example "Ireland", "USA", "Sweden") is compared with the candidate's country. If the text ends in a country the app recognises and the candidate is somewhere else, the candidate carries a "Country mismatch" warning, the Accept button reads "Accept despite mismatch", and the server refuses the accept unless the request acknowledges the warning. The basis then records that the match was accepted despite the warning.

If the place text does not end in a recognised country (for example "Springfield"), the country is shown as not checked. The list of country names is a fixed table in `geocode.ts`; it knows common English and native names, not historical states. "Ireland" against a result in Northern Ireland will warn; that is intended, the user decides.

No candidate is ever accepted automatically.

## What is stored locally

All in the same SQLite file as the rest of the data.

| Table | Contents |
| --- | --- |
| `settings` | `geocoding_enabled` = `0` or `1` |
| `geocode_cache` | provider, normalised query (lowercase, collapsed spaces), cleaned response JSON, `fetched_at` |
| `geocode_decision` | dataset id, place id, decision (`accepted` or `rejected`), candidate JSON, OSM key, provider, query, `decided_at`, `undone_at` |

Queries are place text, so they are treated like the rest of the data: deleting a dataset deletes its decisions and the cached answers they refer to, and "Clear cached answers" in the panel (`DELETE /api/geocode/cache`) empties the cache at any time. Re-importing the same file keeps accepted coordinates and their history, the same way it keeps coordinates entered by hand.

## Logs

One line when a request is sent and one when it is answered, with the host, the query length and the status or result count. Query text, place text, coordinates and URLs are never logged. Errors from the network layer are replaced with fixed messages before they can reach a log or the UI, because they can contain the URL.

## Privacy mode

The query box and the candidates show real place text. In privacy mode the per-place lookup controls stay hidden until the user chooses "Show lookup controls". Accepted places show a masked name, hidden coordinates and a hidden basis, like places entered by hand.

## Endpoints

All of them sit behind the same Host, Origin, client-header and cross-site checks as the rest of the API.

| Method and path | Purpose |
| --- | --- |
| `GET /api/settings` | setting, provider details, cached query count |
| `PUT /api/settings` | `{ geocodingEnabled: boolean }` |
| `POST /api/geocode/lookup` | the only endpoint that can cause an outbound request |
| `POST /api/geocode/accept` | apply a cached candidate (`acknowledgeMismatch: true` needed on a mismatch) |
| `POST /api/geocode/reject` | hide a candidate for a place |
| `POST /api/geocode/restore-rejected` | show rejected candidates for a place again |
| `POST /api/geocode/undo` | remove coordinates that came from a lookup |
| `GET /api/geocode/decisions?place=` | decision history for a place |
| `DELETE /api/geocode/cache` | forget all cached answers |

Errors: 403 `geocode_disabled`, 400 `geocode_invalid`, 404 `geocode_not_found`, 429 `geocode_busy`, 502 `geocode_provider`.

## Provider policy

The public Nominatim service runs on donated servers. Its usage policy is at https://operations.osmfoundation.org/policies/nominatim/ and anyone running Recordsift with lookup on is bound by it. How this app complies:

- At most one request per second: one queue for the whole process, 1.1 seconds between request starts.
- Identifying User-Agent, no stock library agent.
- Results cached; an identical query is not sent twice.
- Only lookups a person asked for, one place at a time. No bulk, periodic or systematic queries, no autocomplete.
- Attribution ("Lookup data © OpenStreetMap contributors, ODbL 1.0") is shown with every result list.
- The service can be turned off at any time with the switch, without a software update.

The policy can change and access can be withdrawn. If the service refuses requests (status 403 or 429) the app reports that and keeps working; use manual entry. The app is meant for one person on one computer. Do not expose it to many users with lookup on.

## Tests

`tests/geocode.test.ts` and `tests/geocode-http.test.ts` inject a fake fetcher and a fake clock through `createGeocoder(db, { fetcher, queue, log })` and `createApp({ geocoder })`. They cover refusal while off, the allowlist, rate limiting, cache hits, validation, timeout and size cap, accept, reject and undo provenance, the mismatch flag, and that logs hold no place text. No test contacts the real service.
