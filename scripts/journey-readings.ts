/**
 * A recording from `record-journey-readings.ts`: JSON lines, plain or Brotli-packed (`.br`), as
 * `scripts/recordings/` keeps them.
 */
import { readFile } from "node:fs/promises";
import { brotliDecompressSync } from "node:zlib";

/** Times in feed seconds since the epoch. */
export type RecordedCall = [
  stopPointId: string | null,
  timetabledArrival: number | null,
  timetabledDeparture: number | null,
  estimatedArrival: number | null,
  estimatedDeparture: number | null,
];

export type JourneyReading = {
  key: string;
  line: string;
  feedAt: number;
  latencyMs: number;
  status?: string;
  calls: RecordedCall[];
};

export type FailedReading = { key: string; error: string };

/** Readings in feed-clock order, and the requests that failed. */
export async function loadJourneyReadings(path: string) {
  const bytes = await readFile(path);
  const text = (path.endsWith(".br") ? brotliDecompressSync(bytes) : bytes).toString("utf8");
  const readings: JourneyReading[] = [];
  const failures: FailedReading[] = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    const record = JSON.parse(line);
    if (record.error) failures.push(record);
    else readings.push(record);
  }
  readings.sort((a, b) => a.feedAt - b.feedAt);
  return { readings, failures };
}

/** Each dated journey's readings, oldest first. */
export function groupByJourney(readings: readonly JourneyReading[]): Map<string, JourneyReading[]> {
  const journeys = new Map<string, JourneyReading[]>();
  for (const reading of readings) {
    const list = journeys.get(reading.key) ?? [];
    list.push(reading);
    journeys.set(reading.key, list);
  }
  return journeys;
}
