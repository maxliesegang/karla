/**
 * Replays a recording (`record-journey-readings.ts`) through vehicle motion models (the app's
 * `getDatedJourneyPlacement`, and any variant beside it) at one-second ticks, as the app would read it, and reports how each moves: reverses, jumps, mid-link stops,
 * distance from hindsight, and how early or late marks leave and reach stops.
 *
 *     npm run replay:motion -- scripts/recordings/journey-readings-2026-12-18.jsonl.br [options]
 *
 *       --interval 30     seconds between the app's readings of a journey (default 30)
 *       --jitter 1        seconds the feed clock is set back at random on each read (default 0), as
 *                         a board's server time, stated in whole seconds, re-fixes it
 *
 * Hindsight is each call's last stated time once the recording ran a minute past it; positions are
 * the calls' index plus progress along the link.
 */

import type { Call, StopEvent } from "../src/data/transit-types.ts";
import { getDatedJourneyTimeline } from "../src/lib/dated-journey-timeline.ts";
import {
  createDatedJourneyMotions,
  getDatedJourneyPlacement,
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

type Options = { path: string; intervalMs: number; jitterMs: number };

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

/** A model places one journey's mark per tick, from the reading the app holds then. */
type Model = {
  name: string;
  place: (stopEvent: StopEvent, stands: readonly Stand[], at: number) => number | undefined;
};

function createAppModel(): Model {
  const motions = createDatedJourneyMotions();
  return {
    name: "app (arrive on time)",
    place: (stopEvent, stands, at) => {
      const placement = getDatedJourneyPlacement(motions, stopEvent, at);
      if (!placement) return undefined;
      const index = stands.findIndex(
        (stand, i) =>
          stand.stopId === placement.fromStopId && stands[i + 1]?.stopId === placement.toStopId,
      );
      return index < 0 ? undefined : index + placement.progress;
    },
  };
}

// --- Replay and measures. ---

type Measures = {
  markMs: number;
  reverses: number;
  reversedLinks: number;
  jumps: number;
  midLinkStops: number;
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
  errors: [],
  departureLags: [],
  arrivalLags: [],
});

function replayJourney(
  model: Model,
  readings: readonly JourneyReading[],
  intervalMs: number,
  jitterMs: number,
  measures: Measures,
) {
  const truthReading = readings.at(-1)!;
  const truth = getStands(toStopEvent(truthReading));
  const settledUntil = truthReading.feedAt * 1_000 - SETTLED_MS;
  const firstAt = readings[0].feedAt * 1_000;
  // The app reads every `intervalMs`; each read takes the newest recorded reading by then.
  let held: { stopEvent: StopEvent; stands: Stand[] } | undefined;
  let nextReadAt = firstAt;
  let clockOffset = 0;
  let seed = readings.length;
  // A fixed sequence per journey, so every model sees the same clock.
  const random = () => {
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
    return seed / 2_147_483_648;
  };
  let cursor = 0;
  let previous: number | undefined;
  let standingSince: number | undefined;
  const leftAt = new Map<number, number>();
  const reachedAt = new Map<number, number>();
  for (let at = firstAt; at <= settledUntil; at += TICK_MS) {
    if (at >= nextReadAt) {
      while (cursor + 1 < readings.length && readings[cursor + 1].feedAt * 1_000 <= at) cursor += 1;
      const stopEvent = toStopEvent(readings[cursor]);
      held = { stopEvent, stands: getStands(stopEvent) };
      nextReadAt += intervalMs;
      clockOffset = -random() * jitterMs;
    }
    if (!held) continue;
    const position = model.place(held.stopEvent, held.stands, at + clockOffset);
    const truthPosition = getStandPosition(truth, at);
    if (position === undefined || truthPosition === undefined) {
      previous = undefined;
      standingSince = undefined;
      continue;
    }
    measures.markMs += TICK_MS;
    measures.errors.push(Math.abs(position - truthPosition));
    if (previous !== undefined) {
      const step = position - previous;
      if (step < -VISIBLE_LINKS) {
        measures.reverses += 1;
        measures.reversedLinks -= step;
      }
      if (step > JUMP_LINKS) measures.jumps += 1;
      const isMidLink = position % 1 > 0.02 && position % 1 < 0.98;
      if (Math.abs(step) < 1e-6 && isMidLink) {
        standingSince ??= at - TICK_MS;
        if (at - standingSince === MID_LINK_STOP_MS) measures.midLinkStops += 1;
      } else standingSince = undefined;
      for (let index = Math.ceil(previous); index <= Math.floor(position); index += 1) {
        if (!reachedAt.has(index) && index > previous) reachedAt.set(index, at);
      }
      const leftIndex = Math.floor(previous);
      if (previous - leftIndex < 1e-9 && position > previous + 1e-6 && !leftAt.has(leftIndex))
        leftAt.set(leftIndex, at);
    }
    previous = position;
  }
  // Only passages the mark was seen making, against their settled times.
  for (const [index, at] of leftAt) {
    if (index > 0 && truth[index] && truth[index].departure <= settledUntil)
      measures.departureLags.push((at - truth[index].departure) / 1_000);
  }
  for (const [index, at] of reachedAt) {
    if (truth[index] && index < truth.length - 1 && truth[index].arrival <= settledUntil)
      measures.arrivalLags.push((at - truth[index].arrival) / 1_000);
  }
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
  const models = [createAppModel()];
  const results = models.map((model) => {
    const measures = emptyMeasures();
    for (const journeyReadings of journeys.values())
      replayJourney(model, journeyReadings, options.intervalMs, options.jitterMs, measures);
    return { model, measures };
  });

  console.log(
    `# Vehicle motion replay: ${journeys.size} journeys, a reading every ${options.intervalMs / 1_000} s, clock jitter ${options.jitterMs / 1_000} s\n`,
  );
  console.log("## Smoothness, per mark-hour\n");
  table(
    ["model", "mark-hours", "reverses", "reversed links", "jumps", "mid-link stops ≥5 s"],
    results.map(({ model, measures: m }) => {
      const hours = m.markMs / 3_600_000;
      return [
        model.name,
        fmt(hours, 1),
        fmt(m.reverses / hours, 1),
        fmt(m.reversedLinks / hours, 2),
        fmt(m.jumps / hours, 1),
        fmt(m.midLinkStops / hours, 1),
      ];
    }),
  );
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
}

await main();
