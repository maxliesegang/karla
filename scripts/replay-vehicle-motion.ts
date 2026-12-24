/**
 * Replays a recording (`record-journey-readings.ts`) through vehicle motion models (the app's
 * `getDatedJourneyPlacements`, and any variant beside it) at one-second ticks, all journeys
 * together, as the app would read it. Reports how each moves: reverses, jumps, mid-link stops,
 * overtakes and exchanges on one link, distance from hindsight, and how early or late marks leave
 * and reach stops.
 *
 *     npm run replay:motion -- scripts/recordings/journey-readings-2026-12-18.jsonl.br [options]
 *
 *       --interval 30     seconds between the app's readings of a journey (default 30)
 *       --jitter 1        seconds the feed clock is set back at random on each read (default 0), as
 *                         a board's server time, stated in whole seconds, re-fixes it
 *       --exchanges       lists each exchange the app's model makes
 *
 * Hindsight is each call's last stated time once the recording ran a minute past it; positions are
 * the calls' index plus progress along the link.
 */

import type { Call, StopEvent } from "../src/data/transit-types.ts";
import { getDatedJourneyTimeline } from "../src/lib/dated-journey-timeline.ts";
import {
  createDatedJourneyMotions,
  getDatedJourneyPlacement,
  getDatedJourneyPlacements,
  type DatedJourneyPlacement,
} from "../src/lib/vehicle-positioning.ts";
import {
  groupByJourney,
  loadJourneyReadings,
  type JourneyReading,
  type RecordedCall,
} from "./journey-readings.ts";

const TICK_MS = 1_000;
/** Hindsight counts only this long before the recording of a journey ends. */
const SETTLED_MS = 60_000;
/** Visible motion: smaller steps are rounding. */
const VISIBLE_LINKS = 0.01;
/** A step this long in one tick is a jump, not travel. */
const JUMP_LINKS = 0.5;
/** A mark standing this long between stops has stopped mid-link. */
const MID_LINK_STOP_MS = 5_000;

type Options = { path: string; intervalMs: number; jitterMs: number; listsExchanges: boolean };

function parseOptions(argv: readonly string[]): Options {
  const read = (name: string): string | undefined => {
    const index = argv.indexOf(`--${name}`);
    return index >= 0 ? argv[index + 1] : undefined;
  };
  const path = argv[0];
  if (!path || path.startsWith("--")) {
    console.error("Name the recording: npm run replay:motion -- recording.jsonl.br");
    process.exit(1);
  }
  const interval = Number(read("interval"));
  return {
    path,
    intervalMs: (Number.isFinite(interval) && interval > 0 ? interval : 30) * 1_000,
    jitterMs: (Number(read("jitter")) || 0) * 1_000,
    listsExchanges: argv.includes("--exchanges"),
  };
}

// --- Readings as the app holds them. ---

const toIso = (seconds: number | null) =>
  seconds === null ? undefined : new Date(seconds * 1_000).toISOString();

const toDelayMinutes = (estimated: number | null, timetabled: number | null) =>
  estimated === null || timetabled === null ? undefined : Math.round((estimated - timetabled) / 60);

/** A recorded call as the TRIAS parser states it; each stop point stands for its own place. */
function toCall([stopPointId, ta, td, ea, ed]: RecordedCall): Call {
  const id = stopPointId ?? "unknown";
  const departureDelay = toDelayMinutes(ed, td);
  const arrivalDelay = toDelayMinutes(ea, ta);
  const delayMinutes = departureDelay ?? arrivalDelay;
  return {
    stopName: id,
    stopPointId: id,
    stopPlaceId: id,
    timetabledArrivalTime: toIso(ta),
    timetabledDepartureTime: toIso(td),
    estimatedArrivalTime: toIso(ea),
    estimatedDepartureTime: toIso(ed),
    delayMinutes,
    arrivalDelayMinutes: arrivalDelay === delayMinutes ? undefined : arrivalDelay,
  };
}

function toStopEvent(reading: JourneyReading): StopEvent {
  const calls = reading.calls.map(toCall);
  const [journeyRef, operatingDayRef] = reading.key.split("@");
  const first = calls[0];
  return {
    id: reading.key,
    journeyRef,
    operatingDayRef,
    datedJourneyId: reading.key,
    lineId: reading.line,
    lineRef: journeyRef,
    ptMode: "tram",
    destinationText: calls.at(-1)?.stopName ?? "",
    minutesUntilDeparture: 0,
    bay: "",
    boardingStopPlaceId: first.stopPlaceId ?? "",
    boardingStopPointId: first.stopPointId ?? "",
    boardingStopPointName: first.stopName,
    status: reading.status === "cancelled" ? "cancelled" : "realtime",
    timetabledDepartureTime:
      first.timetabledDepartureTime ?? first.timetabledArrivalTime ?? new Date(0).toISOString(),
    calls,
  };
}

/** Arrival and departure per call, in feed milliseconds, as the shared timeline expects them. */
type Stand = { stopId: string; arrival: number; departure: number };

const getStands = (stopEvent: StopEvent): Stand[] =>
  getDatedJourneyTimeline(stopEvent.calls ?? []).map(({ call, arrival, departure }) => ({
    stopId: call.stopPlaceId ?? "",
    arrival,
    departure,
  }));

/** Where the stands put the vehicle at `at`: standing at `i`, or `i + share` along the link. */
function getStandPosition(stands: readonly Stand[], at: number): number | undefined {
  if (stands.length < 2 || at < stands[0].departure || at > stands.at(-1)!.arrival)
    return undefined;
  for (let index = 0; index < stands.length - 1; index += 1) {
    const here = stands[index];
    const next = stands[index + 1];
    if (at <= here.departure) return index;
    if (at < next.arrival) {
      const run = next.arrival - here.departure;
      return index + (run > 0 ? (at - here.departure) / run : 1);
    }
  }
  return stands.length - 1;
}

// --- Models. ---

/** A model places every journey's mark per tick, from the readings the app holds then. */
type Model = {
  name: string;
  place: (stopEvents: readonly StopEvent[], at: number) => (DatedJourneyPlacement | null)[];
};

function createAppModel(): Model {
  const motions = createDatedJourneyMotions();
  return {
    name: "app",
    place: (stopEvents, at) =>
      getDatedJourneyPlacements(
        motions,
        stopEvents.map((stopEvent) => ({ stopEvent })),
        at,
      ),
  };
}

/** The app's motion with every journey blind to the others. */
function createUnorderedModel(): Model {
  const motions = createDatedJourneyMotions();
  return {
    name: "app, no order",
    place: (stopEvents, at) =>
      stopEvents.map((stopEvent) => getDatedJourneyPlacement(motions, stopEvent, at)),
  };
}

const getPosition = (
  stands: readonly Stand[],
  placement: DatedJourneyPlacement | null,
): number | undefined => {
  if (!placement) return undefined;
  const index = stands.findIndex(
    (stand, i) =>
      stand.stopId === placement.fromStopId && stands[i + 1]?.stopId === placement.toStopId,
  );
  return index < 0 ? undefined : index + placement.progress;
};

// --- Replay and measures. ---

type Measures = {
  markMs: number;
  reverses: number;
  reversedLinks: number;
  jumps: number;
  midLinkStops: number;
  /** Pairs on one link whose order changed by travelling. */
  overtakes: number;
  exchanges: { at: number; line: string; key: string; link: string; from: number; to: number }[];
  errors: number[];
  departureLags: number[];
  arrivalLags: number[];
};

const emptyMeasures = (): Measures => ({
  markMs: 0,
  reverses: 0,
  reversedLinks: 0,
  jumps: 0,
  midLinkStops: 0,
  overtakes: 0,
  exchanges: [],
  errors: [],
  departureLags: [],
  arrivalLags: [],
});

/** One journey's replay: what the app holds of it, and what its mark has done. */
type Track = {
  readings: readonly JourneyReading[];
  truth: Stand[];
  firstAt: number;
  settledUntil: number;
  held: { stopEvent: StopEvent; stands: Stand[] };
  nextReadAt: number;
  clockOffset: number;
  cursor: number;
  seed: number;
  previous: number | undefined;
  standingSince: number | undefined;
  leftAt: Map<number, number>;
  reachedAt: Map<number, number>;
};

function createTrack(readings: readonly JourneyReading[]): Track {
  const last = readings.at(-1)!;
  const first = toStopEvent(readings[0]);
  return {
    readings,
    truth: getStands(toStopEvent(last)),
    firstAt: readings[0].feedAt * 1_000,
    settledUntil: last.feedAt * 1_000 - SETTLED_MS,
    held: { stopEvent: first, stands: getStands(first) },
    nextReadAt: readings[0].feedAt * 1_000,
    clockOffset: 0,
    cursor: 0,
    seed: readings.length,
    previous: undefined,
    standingSince: undefined,
    leftAt: new Map(),
    reachedAt: new Map(),
  };
}

/** The app reads every `intervalMs`; each read takes the newest recorded reading by then. */
function readTrack(track: Track, at: number, intervalMs: number, jitterMs: number) {
  if (at < track.nextReadAt) return;
  const { readings } = track;
  while (track.cursor + 1 < readings.length && readings[track.cursor + 1].feedAt * 1_000 <= at)
    track.cursor += 1;
  const stopEvent = toStopEvent(readings[track.cursor]);
  track.held = { stopEvent, stands: getStands(stopEvent) };
  track.nextReadAt += intervalMs;
  // A fixed sequence per journey, so every model sees the same clock.
  track.seed = (track.seed * 1_103_515_245 + 12_345) % 2_147_483_648;
  track.clockOffset = -(track.seed / 2_147_483_648) * jitterMs;
}

function measureTrack(
  track: Track,
  placement: DatedJourneyPlacement | null,
  at: number,
  measures: Measures,
) {
  const { previous, truth, leftAt, reachedAt } = track;
  const position = getPosition(track.held.stands, placement);
  const truthPosition = getStandPosition(truth, at);
  if (position === undefined || truthPosition === undefined) {
    track.previous = undefined;
    track.standingSince = undefined;
    return;
  }
  measures.markMs += TICK_MS;
  measures.errors.push(Math.abs(position - truthPosition));
  if (previous !== undefined && placement?.motion === "exchanged") {
    measures.exchanges.push({
      at,
      line: track.readings[0].line,
      key: track.readings[0].key,
      link: `${placement.fromStopId}>${placement.toStopId}`,
      from: previous,
      to: position,
    });
    track.standingSince = undefined;
  } else if (previous !== undefined) {
    const step = position - previous;
    if (step < -VISIBLE_LINKS) {
      measures.reverses += 1;
      measures.reversedLinks -= step;
    }
    if (step > JUMP_LINKS) measures.jumps += 1;
    const isMidLink = position % 1 > 0.02 && position % 1 < 0.98;
    if (Math.abs(step) < 1e-6 && isMidLink) {
      track.standingSince ??= at - TICK_MS;
      if (at - track.standingSince === MID_LINK_STOP_MS) measures.midLinkStops += 1;
    } else track.standingSince = undefined;
    for (let index = Math.ceil(previous); index <= Math.floor(position); index += 1) {
      if (!reachedAt.has(index) && index > previous) reachedAt.set(index, at);
    }
    const leftIndex = Math.floor(previous);
    if (previous - leftIndex < 1e-9 && position > previous + 1e-6 && !leftAt.has(leftIndex))
      leftAt.set(leftIndex, at);
  }
  track.previous = position;
}

/** Only passages the mark was seen making, against their settled times. */
function measurePassages({ truth, settledUntil, leftAt, reachedAt }: Track, measures: Measures) {
  for (const [index, at] of leftAt) {
    if (index > 0 && truth[index] && truth[index].departure <= settledUntil)
      measures.departureLags.push((at - truth[index].departure) / 1_000);
  }
  for (const [index, at] of reachedAt) {
    if (truth[index] && index < truth.length - 1 && truth[index].arrival <= settledUntil)
      measures.arrivalLags.push((at - truth[index].arrival) / 1_000);
  }
}

const isBetweenStops = ({ progress }: DatedJourneyPlacement) => progress > 0.02 && progress < 0.98;

/** Counts pairs that travelled past each other between one tick and the next, on one link. */
function countOvertakes(
  before: ReadonlyMap<Track, DatedJourneyPlacement>,
  now: ReadonlyMap<Track, DatedJourneyPlacement>,
): number {
  let count = 0;
  const shown = [...now].filter(([, placement]) => isBetweenStops(placement));
  for (const [index, [track, a]] of shown.entries()) {
    for (const [other, b] of shown.slice(index + 1)) {
      const [aBefore, bBefore] = [before.get(track), before.get(other)];
      if (!aBefore || !bBefore || a.motion !== "travelled" || b.motion !== "travelled") continue;
      const isOneLink = [b, aBefore, bBefore].every(
        ({ fromStopId, toStopId }) => fromStopId === a.fromStopId && toStopId === a.toStopId,
      );
      if (isOneLink && (aBefore.progress - bBefore.progress) * (a.progress - b.progress) < 0)
        count += 1;
    }
  }
  return count;
}

function replay(
  model: Model,
  journeys: Iterable<readonly JourneyReading[]>,
  { intervalMs, jitterMs }: Options,
): Measures {
  const measures = emptyMeasures();
  const tracks = [...journeys].map(createTrack);
  const endsAt = Math.max(...tracks.map(({ settledUntil }) => settledUntil));
  let before = new Map<Track, DatedJourneyPlacement>();
  for (let at = Math.min(...tracks.map(({ firstAt }) => firstAt)); at <= endsAt; at += TICK_MS) {
    const live = tracks.filter(({ firstAt, settledUntil }) => at >= firstAt && at <= settledUntil);
    for (const track of live) readTrack(track, at, intervalMs, jitterMs);
    // The app has one clock for every mark: the last one read.
    const clockOffset = live.reduce((last, track) => Math.min(last, track.clockOffset), 0);
    const placements = model.place(
      live.map(({ held }) => held.stopEvent),
      at + clockOffset,
    );
    const now = new Map<Track, DatedJourneyPlacement>();
    for (const [index, track] of live.entries()) {
      const placement = placements[index];
      if (placement) now.set(track, placement);
      measureTrack(track, placement, at, measures);
    }
    measures.overtakes += countOvertakes(before, now);
    before = now;
  }
  for (const track of tracks) measurePassages(track, measures);
  return measures;
}

const quantile = (values: readonly number[], q: number): number => {
  if (values.length === 0) return Number.NaN;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
};
const fmt = (value: number, digits = 0) => (Number.isFinite(value) ? value.toFixed(digits) : "–");

function table(head: string[], rows: (string | number)[][]) {
  const cells = [head, ...rows.map((row) => row.map(String))];
  const widths = head.map((_, column) => Math.max(...cells.map((row) => row[column].length)));
  for (const [index, row] of cells.entries()) {
    console.log(row.map((cell, column) => cell.padStart(widths[column])).join("  "));
    if (index === 0) console.log(widths.map((width) => "-".repeat(width)).join("  "));
  }
  console.log();
}

async function main() {
  const options = parseOptions(process.argv.slice(2));
  const { readings } = await loadJourneyReadings(options.path);
  const journeys = groupByJourney(readings);
  // Variants to compare go beside the app's model here.
  const models = [createAppModel(), createUnorderedModel()];
  const results = models.map((model) => ({
    model,
    measures: replay(model, journeys.values(), options),
  }));

  console.log(
    `# Vehicle motion replay: ${journeys.size} journeys, a reading every ${options.intervalMs / 1_000} s, clock jitter ${options.jitterMs / 1_000} s\n`,
  );
  console.log("## Smoothness, per mark-hour\n");
  table(
    [
      "model",
      "mark-hours",
      "reverses",
      "reversed links",
      "jumps",
      "mid-link stops ≥5 s",
      "overtakes*",
      "exchanged marks*",
    ],
    results.map(({ model, measures: m }) => {
      const hours = m.markMs / 3_600_000;
      return [
        model.name,
        fmt(hours, 1),
        fmt(m.reverses / hours, 1),
        fmt(m.reversedLinks / hours, 2),
        fmt(m.jumps / hours, 1),
        fmt(m.midLinkStops / hours, 1),
        m.overtakes,
        m.exchanges.length,
      ];
    }),
  );
  console.log("* in all, not per mark-hour\n");
  console.log("## Distance from hindsight, in links\n");
  table(
    ["model", "median", "p90", "p99"],
    results.map(({ model, measures: m }) => [
      model.name,
      fmt(quantile(m.errors, 0.5), 2),
      fmt(quantile(m.errors, 0.9), 2),
      fmt(quantile(m.errors, 0.99), 2),
    ]),
  );
  console.log("## Passage timing against hindsight, in seconds (negative: early)\n");
  table(
    ["model", "leaves p10", "median", "p90", "reaches p10", "median", "p90"],
    results.map(({ model, measures: m }) => [
      model.name,
      fmt(quantile(m.departureLags, 0.1)),
      fmt(quantile(m.departureLags, 0.5)),
      fmt(quantile(m.departureLags, 0.9)),
      fmt(quantile(m.arrivalLags, 0.1)),
      fmt(quantile(m.arrivalLags, 0.5)),
      fmt(quantile(m.arrivalLags, 0.9)),
    ]),
  );
  if (options.listsExchanges) {
    console.log("## Exchanges\n");
    for (const { at, line, key, link, from, to } of results[0].measures.exchanges)
      console.log(
        `${new Date(at).toISOString()}  ${line.padStart(4)}  ${link}  ${fmt(from, 2)} → ${fmt(to, 2)}  ${key}`,
      );
  }
}

await main();
