# KARLA glossary

The terms the code uses. How the parts work is in [docs/architecture.md](docs/architecture.md).

## Stops

**Stop place** (`StopPlace`, `stopPlaceId`; a route's `stopId`): the app's own stop, with one page
and one address (`europaplatz`). It joins one or more stop points.
_Avoid_: complex, local stop, transit stop, alias

**Stop point** (`stopPointId`): the operator's stop, a stop-level DHID (`de:08212:1003`, TRIAS
`StopPointRef`).
_Avoid_: provider id

**Part** (`StopPlacePart`): one stop point of a joined stop place, as the page names it (`Unten`,
`Oben`, `Vorplatz`).
_Avoid_: level (not every part is one)

**Bay** (`bay`, `bayText`, `bayKind`): the signed track or stand a vehicle stops at, TRIAS's
`PlannedBay` (`3`, `Gleis 3`).
_Avoid_: platform (in code; German copy says Gleis and Bstg.)

**Boarding place**: where a rider walks to at a stop. Usually one stop point, but one can hold
several.

**Network stop / dynamic stop**: a network stop ships with the app, from the stop catalog. A dynamic
stop is first met in a search or a call and lasts for the session.

## Boards

**StopEventBoard**: one reading of a stop's stop events, with its status and the time it was read.
_Avoid_: departure board

**StopEvent**: one row of a board: one dated journey at one stop, departing or arriving. It states
facts about that stop, not about the whole journey.
_Avoid_: departure (for the row; a call still has a departure)

**Serving lines**: the line directions seen calling at a stop this session. They are candidates to
query, not evidence that anything runs.

**Board order**: by time, by bay or by line.

## Journeys

**Journey** (`journeyRef`): a timetable entry that recurs daily, TRIAS's `JourneyRef`.
_Avoid_: trip (TRIAS's Trip is a passenger's itinerary)

**Dated journey** (`datedJourneyId`, `DatedJourneyRef`): a journey on one operating day,
`journeyRef@operatingDayRef`. This is what is requested, tracked, drawn and addressed.
_Avoid_: run, trip, locator

**Vehicle**: the mark drawn for a dated journey.

**Call**: one stop in a dated journey's sequence, with its times and bay (TRIAS `CallAtStop`). The
board's own call is *this call* (`isThisCall`).
_Avoid_: trip call

**DatedJourneyCalls**: all calls of a dated journey, from one trip info request. The calls embedded
in a board are that board's observation, not this.
_Avoid_: run sequence

**DatedJourneyReadingStore**: the latest stop events and calls of each dated journey, inside
`TransitSource`.

**Journey keys**: `getJourneyRecordKey` shares a dated journey's data and requests,
`getDatedJourneyMarkKey` identifies a drawn vehicle, `getBoardRowKey` merges a board's duplicate rows.

**Published journey number** (`publishedJourneyNumber`): the train number a stop event states.
_Avoid_: train number

## Time

**Feed clock**: the operator's clock, set when a board is read and advanced by the device.

**Timetabled / estimated time**: a call's time from the timetable, and its prediction (TRIAS
`TimetabledTime`, `EstimatedTime`).
_Avoid_: scheduled, predicted

**Expected departure instant**: the estimated time, or the timetabled one if there is none.

## Lines

**Line**: the sign a passenger sees, such as "S1" or "2".

**Line ref** (`lineRef`): the provider's id for one direction of a line (`kvv:21005:E:R:s26`). Used
in board filters, never shown.
_Avoid_: route direction id, direction id

**Line identity** (`identity`): a line ref's pool and number without direction (`kvv:22301`). It tells
apart lines of one name, but is not unique within `ddb:`, where two networks' S3 are both
`ddb:920S3`.
_Avoid_: line key

**Pool**: the first segment of a ref (`kvv`, `ddb`): the data set it comes from, not a Verbund.

**PtMode**: the kind of vehicle serving a line, after TRIAS.
_Avoid_: transport mode

**Line bundle**: two lines the rider chose to read together over a shared stretch (`line/S1+S11`).
Never formed automatically.

**Other operator's line**: a line of a pool outside the network's scope. It shows on boards and has
no line page.

**Observed network**: the lines and stops seen in the journeys read.

**Line observation**: the stops and directions learned for one line, which decide the boards to read
for it.

## Riding

**Ride**: one dated journey read on its own, for a rider on board or waiting for it.

**Einstieg / Ausstieg**: the stops where the rider gets on and off, carried in the address. Until the
vehicle has left the Einstieg, the ride is waiting.

**Ansage**: a ride's next stop said aloud.

## Maps

**Experiment page**: the page for trying maps. It holds the Zentrum plan; the region plan and the
geographic map are hidden.

**Zentrum**: the authored list of city-centre stops the plan covers. `zentrum` in code, `center` in
addresses.

**Schematic plan**: the authored drawing of the Zentrum: nodes, edges and lanes.

**Plan options**: the rider's display choices for the Zentrum plan.
_Avoid_: experiments

**Region plan**: the `region` map, an octilinear plan of the observed network. Its **scale** is how
it shrinks with distance from Marktplatz.

**Geographic map**: the `geo` map, with stops at their real positions.

**Daily lines**: the lines the timetable runs on every day of the week.

**Corridor**: a connection between two neighbouring stops observed in journeys. It may be drawn as
several edges but is measured from stop to stop.

**Junction**: an unmarked bend within a corridor.

**Drawn track** (`trackId`): one lane of the plan. Lines of the same trunk and colour share it.

## Boundary

**TransitSource**: the only module that talks to the provider.

**Feed** (`feed.ts`): the provider's answers, decoded, below `TransitSource`.

**TRIAS**: the operator's interface. See [docs/trias-api.md](docs/trias-api.md).

**Network** (`NetworkDefinition`): what the app knows about one network beyond the feed.

**Network scope** (`NetworkScope`): the network's own pools and its area.

**Stop catalog**: the stops of the network's home municipality, generated by `npm run refresh:stops`.
