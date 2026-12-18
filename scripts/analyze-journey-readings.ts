/**
 * Reports on a recording from `record-journey-readings.ts`: how precise the times are, when
 * predictions change, how close they are how long before the event, and what read schedules would
 * have known at each arrival and departure.
 *
 *     npm run probe:readings-report -- scripts/recordings/journey-readings-2026-12-18.jsonl.br
 *
 * The truth is hindsight: a call end's last prediction, once the recording ran 60 s past it. Its
 * error against the real passage is unknown.
 */

import {
  loadJourneyReadings,
  type FailedReading,
  type JourneyReading,
} from "./journey-readings.ts";

type Reading = JourneyReading;
type Failure = FailedReading;

type End = "arrival" | "departure";
/** One call end as each reading stated it, in feed seconds. */
type Series = {
  journey: string;
  line: string;
  end: End;
  timetabled: number;
  points: { at: number; estimated: number | null }[];
};

/** A settled call end: its hindsight instant. */
type Event = Series & { at: number };

const SETTLED_AFTER_S = 60;
const MAX_INTERVAL_S = 30;
const MIN_GAP_S = 15;

const quantile = (values: readonly number[], q: number): number => {
  if (values.length === 0) return Number.NaN;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
};
const fmt = (value: number, digits = 0) => (Number.isFinite(value) ? value.toFixed(digits) : "–");
const pct = (part: number, whole: number) => (whole ? `${fmt((100 * part) / whole)} %` : "–");
const hasSeconds = (seconds: number) => seconds % 60 !== 0;

function table(head: string[], rows: (string | number)[][]) {
  const cells = [head, ...rows.map((row) => row.map(String))];
  const widths = head.map((_, column) => Math.max(...cells.map((row) => row[column].length)));
  for (const [index, row] of cells.entries()) {
    console.log(row.map((cell, column) => cell.padStart(widths[column])).join("  "));
    if (index === 0) console.log(widths.map((width) => "-".repeat(width)).join("  "));
  }
  console.log();
}

function buildSeries(readings: readonly Reading[]): Map<string, Series> {
  const series = new Map<string, Series>();
  for (const reading of readings) {
    for (const [stopPointId, ta, td, ea, ed] of reading.calls) {
      for (const [end, timetabled, estimated] of [
        ["arrival", ta, ea],
        ["departure", td, ed],
      ] as const) {
        if (timetabled === null || !stopPointId) continue;
        const id = `${reading.key}|${stopPointId}|${timetabled}|${end}`;
        let entry = series.get(id);
        if (!entry) {
          entry = { journey: reading.key, line: reading.line, end, timetabled, points: [] };
          series.set(id, entry);
        }
        entry.points.push({ at: reading.feedAt, estimated });
      }
    }
  }
  return series;
}

function settle(series: Iterable<Series>): Event[] {
  const events: Event[] = [];
  for (const entry of series) {
    const last = entry.points.at(-1);
    if (!last || last.estimated === null) continue;
    // Seen from before the event, and long enough after it that the time has stopped moving.
    if (entry.points[0].at > last.estimated - 30) continue;
    if (last.at < last.estimated + SETTLED_AFTER_S) continue;
    events.push({ ...entry, at: last.estimated });
  }
  return events;
}

/** The prediction a reader had at `at`: the latest point no later than it. */
function knownAt(points: Series["points"], at: number): number | null | undefined {
  let known: number | null | undefined;
  for (const point of points) {
    if (point.at > at) break;
    known = point.estimated;
  }
  return known;
}

function reportVolume(readings: readonly Reading[], failures: readonly Failure[]) {
  const journeys = new Map<string, number[]>();
  for (const reading of readings) {
    const times = journeys.get(reading.key) ?? [];
    times.push(reading.feedAt);
    journeys.set(reading.key, times);
  }
  const gaps = [...journeys.values()].flatMap((times) =>
    times.slice(1).map((time, index) => time - times[index]),
  );
  const minutes = (readings.at(-1)!.feedAt - readings[0].feedAt) / 60;
  console.log("## Recording\n");
  table(
    ["minutes", "journeys", "readings", "failed", "median latency ms", "median gap s", "p90 gap s"],
    [
      [
        fmt(minutes),
        journeys.size,
        readings.length,
        failures.length,
        fmt(
          quantile(
            readings.map((r) => r.latencyMs),
            0.5,
          ),
        ),
        fmt(quantile(gaps, 0.5)),
        fmt(quantile(gaps, 0.9)),
      ],
    ],
  );
}

function reportPrecision(series: readonly Series[]) {
  const byLine = new Map<
    string,
    { ends: number; estimated: number; estSec: number; ttSec: number }
  >();
  for (const entry of series) {
    const stats = byLine.get(entry.line) ?? { ends: 0, estimated: 0, estSec: 0, ttSec: 0 };
    stats.ends += 1;
    if (hasSeconds(entry.timetabled)) stats.ttSec += 1;
    const estimates = entry.points.flatMap((point) => point.estimated ?? []);
    if (estimates.length) {
      stats.estimated += 1;
      if (estimates.some(hasSeconds)) stats.estSec += 1;
    }
    byLine.set(entry.line, stats);
  }
  console.log("## Precision per line\n");
  console.log("Call ends; share with a prediction, and with seconds other than :00.\n");
  table(
    ["line", "call ends", "predicted", "prediction has seconds", "timetable has seconds"],
    [...byLine]
      .sort(([a], [b]) => a.localeCompare(b, "de", { numeric: true }))
      .map(([line, s]) => [
        line,
        s.ends,
        pct(s.estimated, s.ends),
        pct(s.estSec, s.estimated),
        pct(s.ttSec, s.ends),
      ]),
  );
}

const REVISION_BUCKETS: [string, number, number][] = [
  ["> 5 min before", -Infinity, -300],
  ["5–2 min before", -300, -120],
  ["120–60 s before", -120, -60],
  ["60–30 s before", -60, -30],
  ["30–0 s before", -30, 0],
  ["0–30 s after", 0, 30],
  ["30–60 s after", 30, 60],
];

function reportRevisions(events: readonly Event[]) {
  console.log("## When predictions change\n");
  console.log(
    "Changes of a settled call end's prediction, by when they were read against the event.\n",
  );
  for (const end of ["arrival", "departure"] as const) {
    const changes: { offset: number; size: number }[] = [];
    let pastThenMoved = 0;
    let ends = 0;
    for (const event of events.filter((e) => e.end === end)) {
      ends += 1;
      let movedWhilePast = false;
      for (const [index, point] of event.points.entries()) {
        const before = event.points[index - 1]?.estimated;
        if (index === 0 || before == null || point.estimated == null) continue;
        if (point.estimated === before) continue;
        changes.push({ offset: point.at - event.at, size: point.estimated - before });
        // The feed held a time already past, then moved it later: the vehicle was still there.
        if (point.at > before + 5 && point.estimated > before) movedWhilePast = true;
      }
      if (movedWhilePast) pastThenMoved += 1;
    }
    console.log(`### ${end}s: ${ends} settled, ${changes.length} changes\n`);
    table(
      ["read", "changes", "later", "median |Δ| s", "p90 |Δ| s"],
      REVISION_BUCKETS.map(([label, from, to]) => {
        const within = changes.filter((c) => c.offset >= from && c.offset < to);
        const sizes = within.map((c) => Math.abs(c.size));
        return [
          label,
          within.length,
          pct(within.filter((c) => c.size > 0).length, within.length),
          fmt(quantile(sizes, 0.5)),
          fmt(quantile(sizes, 0.9)),
        ];
      }),
    );
    console.log(
      `Held a past time and then moved it later: ${pastThenMoved} of ${ends} (${pct(pastThenMoved, ends)}).\n`,
    );
  }
}

const LEADS_S = [300, 180, 120, 90, 60, 45, 30, 20, 10, 5, 0, -10, -20, -30];

function reportLeads(events: readonly Event[]) {
  console.log("## Prediction error by lead\n");
  console.log(
    "|prediction − hindsight| read this many seconds before the event (negative: after).\n",
  );
  for (const end of ["arrival", "departure"] as const) {
    console.log(`### ${end}s\n`);
    table(
      ["lead s", "n", "median s", "p90 s", "within 10 s"],
      LEADS_S.map((lead) => {
        const errors = events
          .filter((e) => e.end === end)
          .flatMap((e) => {
            const known = knownAt(e.points, e.at - lead);
            return known == null ? [] : [Math.abs(known - e.at)];
          });
        return [
          lead,
          errors.length,
          fmt(quantile(errors, 0.5)),
          fmt(quantile(errors, 0.9)),
          pct(errors.filter((error) => error <= 10).length, errors.length),
        ];
      }),
    );
  }
}

type Schedule = { name: string; reads: (journey: JourneyRecording) => number[] };
type JourneyRecording = { readings: Reading[]; events: Event[] };

const fixed = (interval: number): Schedule => ({
  name: `every ${interval} s`,
  reads: ({ readings }) => {
    const reads: number[] = [];
    for (let at = readings[0].feedAt; at <= readings.at(-1)!.feedAt; at += interval) reads.push(at);
    return reads;
  },
});

/** Read after each departure and before each arrival, and at most `MAX_INTERVAL_S` apart. */
const keyMoments = (afterDeparture: number, beforeArrival: number): Schedule => ({
  name: `departure +${afterDeparture} s, arrival −${beforeArrival} s`,
  reads: ({ readings }) => {
    const reads = [readings[0].feedAt];
    const lastAt = readings.at(-1)!.feedAt;
    for (;;) {
      const last = reads.at(-1)!;
      const reading = latestReading(readings, last);
      const moments = (reading?.calls ?? []).flatMap(([, ta, td, ea, ed]) => {
        const arrival = ea ?? ta;
        const departure = ed ?? td;
        return [
          ...(arrival !== null ? [arrival - beforeArrival] : []),
          ...(departure !== null ? [departure + afterDeparture] : []),
        ].filter((moment) => moment > last);
      });
      const nextKey = Math.min(...moments);
      const next = Math.max(last + MIN_GAP_S, Math.min(last + MAX_INTERVAL_S, nextKey));
      if (next > lastAt) return reads;
      reads.push(next);
    }
  },
});

function latestReading(readings: readonly Reading[], at: number): Reading | undefined {
  let latest: Reading | undefined;
  for (const reading of readings) {
    if (reading.feedAt > at) break;
    latest = reading;
  }
  return latest;
}

function reportSchedules(events: readonly Event[], readings: readonly Reading[]) {
  const journeys = new Map<string, JourneyRecording>();
  for (const reading of readings) {
    const journey = journeys.get(reading.key) ?? { readings: [], events: [] };
    journey.readings.push(reading);
    journeys.set(reading.key, journey);
  }
  for (const event of events) journeys.get(event.journey)?.events.push(event);
  const schedules = [
    fixed(60),
    fixed(30),
    fixed(15),
    ...[5, 10, 20].flatMap((after) => [10, 20, 30].map((before) => keyMoments(after, before))),
  ];
  console.log("## Read schedules\n");
  console.log(
    `What each schedule knew at the event: |prediction − hindsight|. Readings come from the recording, so a read lands on the newest one no later than it. Key moments read at most ${MAX_INTERVAL_S} s and at least ${MIN_GAP_S} s apart.\n`,
  );
  for (const end of ["arrival", "departure"] as const) {
    console.log(`### ${end}s\n`);
    table(
      ["schedule", "reads/min", "median s", "p90 s", "within 10 s"],
      schedules.map((schedule) => {
        let reads = 0;
        let minutes = 0;
        const errors: number[] = [];
        for (const journey of journeys.values()) {
          const times = schedule.reads(journey);
          reads += times.length;
          minutes += (journey.readings.at(-1)!.feedAt - journey.readings[0].feedAt) / 60;
          for (const event of journey.events.filter((e) => e.end === end)) {
            const readAt = times.filter((time) => time <= event.at).at(-1);
            if (readAt === undefined) continue;
            const known = knownAt(event.points, readAt);
            if (known != null) errors.push(Math.abs(known - event.at));
          }
        }
        return [
          schedule.name,
          fmt(reads / minutes, 1),
          fmt(quantile(errors, 0.5)),
          fmt(quantile(errors, 0.9)),
          pct(errors.filter((error) => error <= 10).length, errors.length),
        ];
      }),
    );
  }
}

async function main() {
  const path = process.argv[2];
  if (!path) {
    console.error("Name the recording: npm run probe:readings-report -- readings.jsonl");
    process.exit(1);
  }
  const { readings, failures } = await loadJourneyReadings(path);
  if (readings.length === 0) {
    console.error("No readings in the recording.");
    process.exit(1);
  }
  const series = [...buildSeries(readings).values()];
  const events = settle(series);
  reportVolume(readings, failures);
  reportPrecision(series);
  reportRevisions(events);
  reportLeads(events);
  reportSchedules(events, readings);
}

await main();
