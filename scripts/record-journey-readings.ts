/**
 * Records dated journeys through the Zentrum, each read every few seconds straight from TRIAS (no
 * proxy cache), as evidence for vehicle motion: when predictions change, and how they settle.
 * `analyze-journey-readings.ts` reports on the file.
 *
 *     npm run probe:readings -- --out readings.jsonl [options]
 *
 *       --minutes 30        how long to record (default 30)
 *       --interval 5        seconds between a journey's readings (default 5)
 *       --journeys 30       journeys read at once (default 30)
 *       --stops de:08212:37,de:08212:1004   stop points whose departures name the journeys
 *
 * Each line is one reading: the feed's clock, and per call its stop point and four times. The
 * requestor ref is read as `trias-direct.ts` reads it and never written.
 */

import { appendFile } from "node:fs/promises";
import type { DatedJourneyRef, FeedStopEvent } from "../src/data/feed.ts";
import { parseTriasStopEvents, parseTriasTripInfo } from "../src/data/trias-parsers.ts";
import { envelope, readRequestorRef, TRIAS_ENDPOINT } from "./trias-direct.ts";

/** Europaplatz, Marktplatz, Kronenplatz and Ettlinger Tor, tunnel and street. */
const DEFAULT_STOP_POINT_IDS = [
  "de:08212:37",
  "de:08212:1004",
  "de:08212:1003",
  "de:08212:1011",
  "de:08212:1002",
  "de:08212:80",
  "de:08212:71",
  "de:08212:1012",
];
const DISCOVERY_INTERVAL_MS = 60_000;
const BOARD_ROWS = 20;
/** A journey is taken up when it leaves a watched stop within this… */
const TAKE_UP_AHEAD_MS = 8 * 60_000;
/** …and read until this long after it left there: its way through the Zentrum. */
const FOLLOW_AFTER_MS = 15 * 60_000;
const MAX_FAILURES = 3;
const TIMEOUT_MS = 15_000;
const RAIL_MODES = new Set(["tram", "lightRail"]);

type Options = {
  outPath: string;
  durationMs: number;
  intervalMs: number;
  maxJourneys: number;
  stopPointIds: string[];
};

function parseOptions(argv: readonly string[]): Options {
  const read = (name: string): string | undefined => {
    const index = argv.indexOf(`--${name}`);
    return index >= 0 ? argv[index + 1] : undefined;
  };
  const number = (name: string, fallback: number): number => {
    const value = Number(read(name));
    return Number.isFinite(value) && value > 0 ? value : fallback;
  };
  const outPath = read("out");
  if (!outPath) {
    console.error("Name the recording: --out readings.jsonl");
    process.exit(1);
  }
  return {
    outPath,
    durationMs: number("minutes", 30) * 60_000,
    intervalMs: number("interval", 5) * 1_000,
    maxJourneys: number("journeys", 30),
    stopPointIds: (read("stops") ?? DEFAULT_STOP_POINT_IDS.join(",")).split(",").filter(Boolean),
  };
}

const requestorRef = readRequestorRef();

async function post(payload: string): Promise<string> {
  const response = await fetch(TRIAS_ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "text/xml" },
    body: envelope(requestorRef, payload),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.text();
}

const boardPayload = (stopPointId: string) => `<StopEventRequest>
  <Location><LocationRef><StopPointRef>${stopPointId}</StopPointRef></LocationRef></Location>
  <Params>
    <NumberOfResults>${BOARD_ROWS}</NumberOfResults>
    <StopEventType>departure</StopEventType>
    <IncludePreviousCalls>false</IncludePreviousCalls>
    <IncludeOnwardCalls>false</IncludeOnwardCalls>
    <IncludeRealtimeData>true</IncludeRealtimeData>
  </Params>
</StopEventRequest>`;

const tripInfoPayload = ({ journeyRef, operatingDayRef }: DatedJourneyRef) => `<TripInfoRequest>
  <JourneyRef>${journeyRef}</JourneyRef>
  <OperatingDayRef>${operatingDayRef}</OperatingDayRef>
  <Params>
    <UseTimetabledDataOnly>false</UseTimetabledDataOnly>
    <IncludeCalls>true</IncludeCalls>
    <IncludeService>true</IncludeService>
  </Params>
</TripInfoRequest>`;

type Tracked = DatedJourneyRef & { lineId: string; leavesAt: number; failures: number };

const toInstant = (value: string | undefined): number | undefined => {
  const parsed = value ? Date.parse(value) : Number.NaN;
  return Number.isFinite(parsed) ? parsed : undefined;
};

/** Seconds since the epoch, or null: compact and exact for times stated to the second. */
const toSeconds = (value: string | undefined): number | null => {
  const instant = toInstant(value);
  return instant === undefined ? null : instant / 1_000;
};

const getLeavesAt = (stopEvent: FeedStopEvent): number | undefined =>
  toInstant(stopEvent.estimatedDepartureTime) ?? toInstant(stopEvent.timetabledDepartureTime);

async function main() {
  const options = parseOptions(process.argv.slice(2));
  const tracked = new Map<string, Tracked>();
  const startedAt = Date.now();
  const endsAt = startedAt + options.durationMs;
  let readings = 0;
  let failures = 0;
  let feedNow = startedAt;

  const write = (record: object) => appendFile(options.outPath, `${JSON.stringify(record)}\n`);

  async function discover() {
    for (const stopPointId of options.stopPointIds) {
      try {
        const board = parseTriasStopEvents(await post(boardPayload(stopPointId)), stopPointId);
        feedNow = Date.parse(board.serverTime);
        for (const stopEvent of board.stopEvents) {
          const { journeyRef, operatingDayRef } = stopEvent;
          const leavesAt = getLeavesAt(stopEvent);
          if (!journeyRef || !operatingDayRef || leavesAt === undefined) continue;
          if (!RAIL_MODES.has(stopEvent.ptMode)) continue;
          const key = `${journeyRef}@${operatingDayRef}`;
          if (tracked.has(key) || tracked.size >= options.maxJourneys) continue;
          if (leavesAt - feedNow > TAKE_UP_AHEAD_MS) continue;
          tracked.set(key, {
            journeyRef,
            operatingDayRef,
            lineId: stopEvent.lineId,
            leavesAt,
            failures: 0,
          });
        }
      } catch (error) {
        console.error(`board ${stopPointId}: ${(error as Error).message}`);
      }
    }
  }

  async function readJourney(key: string, journey: Tracked) {
    const requestedAt = Date.now();
    try {
      const tripInfo = parseTriasTripInfo(await post(tripInfoPayload(journey)), journey);
      readings += 1;
      journey.failures = 0;
      feedNow = Date.parse(tripInfo.serverTime);
      await write({
        key,
        line: journey.lineId,
        feedAt: feedNow / 1_000,
        requestedAt: requestedAt / 1_000,
        latencyMs: Date.now() - requestedAt,
        status: tripInfo.status,
        calls: tripInfo.calls.map((call) => [
          call.stopPointId ?? null,
          toSeconds(call.timetabledArrivalTime),
          toSeconds(call.timetabledDepartureTime),
          toSeconds(call.estimatedArrivalTime),
          toSeconds(call.estimatedDepartureTime),
        ]),
      });
    } catch (error) {
      failures += 1;
      journey.failures += 1;
      await write({ key, requestedAt: requestedAt / 1_000, error: (error as Error).message });
    }
  }

  console.log(
    `Recording to ${options.outPath} for ${options.durationMs / 60_000} min: up to ${options.maxJourneys} journeys every ${options.intervalMs / 1_000} s.`,
  );
  let nextDiscoveryAt = 0;
  while (Date.now() < endsAt) {
    const roundStartedAt = Date.now();
    if (roundStartedAt >= nextDiscoveryAt) {
      await discover();
      nextDiscoveryAt = roundStartedAt + DISCOVERY_INTERVAL_MS;
    }
    for (const [key, journey] of tracked) {
      if (feedNow > journey.leavesAt + FOLLOW_AFTER_MS || journey.failures >= MAX_FAILURES)
        tracked.delete(key);
    }
    const journeys = [...tracked];
    const spacing = options.intervalMs / Math.max(1, journeys.length);
    await Promise.all(
      journeys.map(async ([key, journey], index) => {
        await new Promise((resolve) => setTimeout(resolve, index * spacing));
        await readJourney(key, journey);
      }),
    );
    const elapsedMinutes = Math.floor((Date.now() - startedAt) / 60_000);
    process.stdout.write(
      `\r${elapsedMinutes} min · ${tracked.size} journeys · ${readings} readings · ${failures} failed   `,
    );
    await new Promise((resolve) =>
      setTimeout(resolve, Math.max(0, roundStartedAt + options.intervalMs - Date.now())),
    );
  }
  console.log(`\nDone: ${readings} readings, ${failures} failed.`);
}

await main();
