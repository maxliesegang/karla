# KARLA

A static React + TypeScript + Vite site showing live public transport departures from the TRIAS
feed, for one network per build (KVV).

Read before you change:

- a request or parser: [docs/trias-api.md](docs/trias-api.md)
- polling, vehicle marks, maps or stop places: [docs/architecture.md](docs/architecture.md)
- routes: [docs/addresses.md](docs/addresses.md); the unattended board:
  [docs/station-board.md](docs/station-board.md)
- KVV data, stops or colours: [docs/networks/kvv.md](docs/networks/kvv.md)
- the PHP proxy: [proxy/README.md](proxy/README.md)
- names in unfamiliar code: [CONTEXT.md](CONTEXT.md), the glossary

## Commands

```bash
npm test                     # with the build, must pass before handing off
npm run build                # also type-checks src, scripts and tests
npm run lint
npm run format               # Biome decides the style
npm run refresh:stops        # stop catalog, from TRIAS and GTFS
npm run refresh:stop-places  # after editing stop-place-overrides.ts
npm run refresh:line-colors
npm run solve:zentrum        # measures the Zentrum plan against the feed and solves its layout
npm run solve:region
npm run probe:trias          # feed measurements; each probe:* script documents its options
```

The `refresh:*` scripts write `src/networks/<id>/generated/`. Change the script or its input, never
the output.

## Layout

- `src/App.tsx` is the shell. `routing.ts`, `selection.ts`, `selected-line.ts` and `view-layout.ts`
  beside it turn an address into what is shown.
- `src/lib/`: pure domain logic, no React.
- `src/hooks/`: polling (`useKeyedLoad`), store subscriptions, device state.
- `src/components/`: views, with German copy.
- `src/data/`: `TransitSource`, the TRIAS client and parsers, the dated journey store.
- `src/networks/<id>/`: everything true of one network only.
- `proxy/`: the only server code.
- `tests/`: `node --test`, without network access. Fixtures are in `tests/support/fixtures.ts`; hooks
  are tested with `tests/support/render-hook.ts`.

## Constraints

- **Provider access stays behind `TransitSource`.** Views never fetch, resolve ids or merge readings.
- **The requestor ref is secret.** It lives in `.env.local` and on the proxy's server, never in the
  repo or the client.
- **Generic code names no network.** It reads `network` (`NetworkDefinition`). Only the Zentrum and
  the region plan import KVV directly.
- **Lines and stops shown come from live journeys**, so a line that stops running disappears without
  an edit.
- **Stops are stop-level DHIDs** (`de:08212:1003`). Slugs (`stopId`) are only addresses.
- **A dated journey is a `JourneyRef` on an `OperatingDayRef`.** Always use both: the `JourneyRef`
  recurs daily. All views share one reading of it.
- **Bandwidth matters.** Hidden pages neither poll nor tick. To see further along a line, filter the
  board by line instead of asking for more rows. Fetch a journey's calls once, not once per stop.
- **Addresses degrade.** A journey that is gone falls back to its line, a line to its stop.
- **Navigate through `routePaths` and `navigateTo`.** Components get the time from props or clock
  hooks, not `Date.now()`, and the address from the route, not `window.location`.

## Data honesty

- Without a prediction, a departure reads "ohne Echtzeit" and its vehicle mark is dashed. An estimate
  from the timetable reads "nach Fahrplan".
- Count minutes against the feed's clock (`lib/feed-clock.ts`), not the device's.
- A failed refresh keeps the last good board and states its age.
- A row's countdown, printed time and position all come from `findExpectedDepartureInstant`.
- Keep times to the second where the feed states them (`getCallShiftMs`). Delays print as rounded
  whole minutes. The last minute counts in ten-second steps only if the rider turned that on and the
  prediction is stated to the second.
- Always show cancellations, diversions and operating notes.
- A line without a verified colour gets a neutral badge.

## Style

- Identifiers use US spelling and the glossary's TRIAS terms. Names from the provider keep its
  spelling (`PlannedBay`). The city-centre map is `zentrum` in code and `center` in addresses.
- Comment only what the code cannot say: a feed quirk, a measured constant, a hidden constraint. One
  line is normal, three the limit. Shorten longer comments when you touch them.
- Comments and docs state the current rule. How it was found belongs in the commit message.
- Keep each fact in one document and link to it. Update the document with the behaviour.
- A bug fix gets a test, not a new rule here.

## Issues

Issues and specs are local files under `.scratch/`; see
[docs/agents/issue-tracker.md](docs/agents/issue-tracker.md), which also lists the triage labels.
