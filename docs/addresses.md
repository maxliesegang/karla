# Addresses

Routing is hash-based, so every view can be linked to. `src/routing.ts` parses and builds all paths.

| Address | View |
| --- | --- |
| `#/` | home: search, saved and recent stops, other pages |
| `#/network` | line index |
| `#/nearby` | up to six stops within 900 m of the device |
| `#/saved` | saved stops, to reorder or remove |
| `#/settings` | settings, privacy and data terms |
| `#/stop/europaplatz` | a stop's departure board |
| `#/stop/hauptbahnhof/vorplatz` | the board of one part of a stop |
| `#/stop/europaplatz/line/2` | a line, beside the board |
| `#/stop/hochstetten/line/S1+S11` | two lines read together |
| `#/stop/stuttgart-hauptbahnhof--8daite/line/S1@ddb:920S1` | another operator's line, by name and identity |
| `#/stop/europaplatz/line/2/journey/:journeyRef/:day` | one journey of that line |
| `#/stop/europaplatz/journey/:journeyRef/:day` | one journey opened from the board |
| `#/line/2` | a line without a stop; opens at the first stop it is seen calling at |
| `#/journey/:journeyRef/:day` | a ride: the journey on its own |
| `#/journey/:journeyRef/:day/from/:stopId/to/:stopId` | a ride with Einstieg and Ausstieg; either may be left out |
| `#/experiment` | the experiment page with the Zentrum plan |
| `#/experiment/center/line/2` | the plan following a line |
| `#/experiment/center/stop/marktplatz` | the plan read from a stop |
| `#/experiment/center/full/…` | the plan at screen size, with the same `line` and `stop` endings |

`:journeyRef` and `:day` are TRIAS's `JourneyRef` and `OperatingDayRef`, for example
`#/journey/kvv:22311:E:H:s26:161/2026-10-27`.

`#/experiment/geo` and `#/experiment/region` open the Zentrum plan while
`ARE_OTHER_EXPERIMENT_MAPS_SHOWN` is off.

## Stop ids

A stop's id is its name before any `/` (`ettlinger-tor`), led by the district outside Karlsruhe
(`durlach-turmberg`). A stop beyond the catalog is `name--digest`.

A place with several stop points offers `Alle` and each part (`Oben`, `Unten`). A part's board
reaches further ahead because it reads only its own stop point. While stops are remembered, a bare
stop address opens the part chosen last; a line or journey address reads the whole place.

## Without an address

The app opens the stop last read, or the home if there is none or the *Beim Öffnen* setting says so.
It asks for the location only when the rider taps *Nähe*.
