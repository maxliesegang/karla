# Architecture

```text
TRIAS ── proxy/ ── TriasClient, parsers ── TransitSource ── hooks ── views
          key,       src/data/                store        polling
          cache
```

The proxy adds the access key and caches replies; it does not parse them. `TransitSource` resolves
stops, merges readings and keeps one record per dated journey, which every view reads.

`VITE_NETWORK` picks the network a build reads (default and only: `kvv`). What the app knows about it
beyond the feed is its `NetworkDefinition` in `src/networks/<id>/`. Boards show every operator's
departures; only the network's own lines are observed and get line pages.

## Stop places

`src/lib/stop-places.ts` joins stop points into one place if they share a name (before its bracket)
and district and are within 250 m. `stop-place-overrides.ts` corrects what this rule misses. A stop
beyond the catalog is registered for the session when a search or a call names it.

A stop point can hold several **boarding places**: Europaplatz's street stop has tram and bus bays
107 m apart. The Zentrum plan derives them from bay positions and the neighbouring calls observed at
each bay.

## Reading the feed

| Reading | Refresh |
| --- | --- |
| Stop board | 30 s |
| Boards along an open line, filtered to that line | 90 s |
| Dated journeys on a line or in the Zentrum | when older than 60 s |
| Zentrum: posts at exits and termini | 90 s |
| Zentrum: all stops, to find changed routes | 5 min |
| Posts beyond the Zentrum | 20 min |

- An open line reads its stops' boards without calls, then each dated journey once. Twenty rows of
  one line reach hours ahead; twenty rows of a busy stop reach minutes.
- A failed refresh keeps the last board for ten minutes; after that the board is unavailable.
- `src/lib/observed-network.ts` builds the lines and stops shown from the journeys read.
- The Zentrum finds its posts from the calls of live journeys: the last stop before each exit, and
  arrivals and departures at termini inside it. Journeys count from ten minutes before they enter
  the area until two minutes after they leave.
- The nearby search sends only the ~500 m grid cell of the location, and refuses a fix coarser than
  500 m.

## Lines and directions

- A direction is named by the place it heads into (`Richtung Ettlingen`), not by the headsign.
  Karlsruhe's districts count as places. A short working that shares the route adds its end
  (`Richtung Ettlingen → Bad Herrenalb`).
- Two lines can be read together (`S1+S11`) where this visit saw both on the same route out of the
  stop for at least three calls. Each keeps its sign and address; the diagram forks where they part.

## Vehicle marks

TRIAS states no vehicle positions. Marks are placed from each journey's calls
(`src/lib/vehicle-positioning.ts`):

- A mark aims to reach each stop at its stated arrival and moves only forward.
- Marks keep their order between two stops. If the feed contradicts it by more than 30 s, both glide
  to their stated positions within a second; only then may a mark move back. The dev server shows
  such an exchange at `/tests/demo/vehicle-exchange.html`.
- A mark at a terminus is quieter. An arrival and the departure it turns into share one mark where
  the rules in `src/lib/line-turnarounds.ts` pair them.
- On the Zentrum plan a standing tram shows on both sides of the stop's capsule. Two facing each
  other on one lane show only their noses.

## Maps

- **Zentrum plan**: authored in `src/lib/zentrum-schematic-plan.ts` and `src/data/zentrum-stops.ts`.
  Corridors run horizontally, vertically or at 45°. `npm run solve:zentrum` checks it against the
  feed.
- **Region plan** (hidden): an octilinear plan solved offline by `npm run solve:region`. It keeps the
  Zentrum plan's shape at its centre and draws the region at a smaller scale.
- **Geographic map** (hidden): stops at their real positions, linked in the order journeys call.

The region plan and the geographic map draw only lines the timetable runs every day of the week.

## Ride announcements

If the rider turns them on, a ride's next stop is spoken once the vehicle has left the one before.
Screen readers hear it regardless.

- Before the Einstieg: where the vehicle is heading and how many stops remain, then its line and
  direction when the Einstieg is next.
- On board: the Ausstieg is announced two stops ahead, as the next stop, and again just before it on
  a long link.
- Einstieg and Ausstieg also vibrate.

## Offline

`public/sw.js` caches the app shell in production builds, so the app opens without a connection. It
never caches feed replies. The page is fetched network-first, so a deploy arrives on the next launch.
