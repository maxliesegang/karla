import type { Call } from "../data/transit-types";

export type TimedDatedJourneyCall = { call: Call; arrival: number; departure: number };
type CallEnd = "arrival" | "departure";

/** The published instant at a call, without deviation; either end stands in for the other. */
export function getTimetabledCallInstant(call: Call, end: CallEnd): number | undefined {
  const published =
    end === "arrival"
      ? (call.timetabledArrivalTime ?? call.timetabledDepartureTime)
      : (call.timetabledDepartureTime ?? call.timetabledArrivalTime);
  const instant = published ? Date.parse(published) : Number.NaN;
  return Number.isFinite(instant) ? instant : undefined;
}

function getEstimatedShiftMs(call: Call, end: CallEnd): number | undefined {
  const timetabled = getTimetabledCallInstant(call, end);
  const estimated = Date.parse(
    (end === "arrival" ? call.estimatedArrivalTime : call.estimatedDepartureTime) ?? "",
  );
  return Number.isFinite(estimated) && timetabled !== undefined
    ? estimated - timetabled
    : undefined;
}

function getStatedShiftMs(call: Call, end: CallEnd): number | undefined {
  const minutes = end === "arrival" ? call.arrivalDelayMinutes : call.delayMinutes;
  return minutes === undefined ? undefined : minutes * 60_000;
}

/**
 * A call end's deviation: a prediction at either end before a stated minute delay, its own end
 * first. `undefined`: the call is not monitored.
 */
export const getCallShiftMs = (call: Call, end: CallEnd): number | undefined => {
  const other = end === "arrival" ? "departure" : "arrival";
  return (
    getEstimatedShiftMs(call, end) ??
    getEstimatedShiftMs(call, other) ??
    getStatedShiftMs(call, end) ??
    getStatedShiftMs(call, other)
  );
};

/** Missing deviations inherit the nearest stated one; expected calls never run backwards. */
export function getDatedJourneyTimeline(calls: readonly Call[]): TimedDatedJourneyCall[] {
  const timetabled = calls.flatMap((call) => {
    const arrival = getTimetabledCallInstant(call, "arrival");
    const departure = getTimetabledCallInstant(call, "departure");
    if (arrival === undefined || departure === undefined) return [];
    const arrivalShift = getCallShiftMs(call, "arrival");
    const departureShift = getCallShiftMs(call, "departure");
    return [{ call, arrival, departure, arrivalShift, departureShift }];
  });
  const firstStated = timetabled.findIndex((call) => call.departureShift !== undefined);
  let carried = timetabled[firstStated]?.departureShift ?? 0;
  let earliest = Number.NEGATIVE_INFINITY;
  return timetabled.map((entry, index) => {
    const arrivalShift =
      entry.arrivalShift ??
      (index < firstStated ? timetabled[firstStated].arrivalShift : carried) ??
      0;
    const departureShift = entry.departureShift ?? carried;
    carried = departureShift;
    const arrival = Math.max(earliest, entry.arrival + arrivalShift);
    const departure = Math.max(arrival, entry.departure + departureShift);
    earliest = departure;
    return { call: entry.call, arrival, departure };
  });
}
