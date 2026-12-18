import type { StopEvent, StopEventBoard } from "../data/transit-types";

/**
 * Times against the feed's clock, not the device's: the offset is fixed when a board arrives and
 * advances with the device. *Feed time* is the source's clock now, *board age* how long ago the
 * board was read, and the *countdown* is derived from the expected departure instant.
 */

/** The feed's server time when the board was read, advanced by the time since. */
export function getFeedNow(stopEventBoard: StopEventBoard | null, now: number): number {
  if (!stopEventBoard || stopEventBoard.dataStatus !== "live") return now;
  const serverTime = Date.parse(stopEventBoard.feedUpdatedAt);
  if (!Number.isFinite(serverTime)) return now;
  return serverTime + (now - stopEventBoard.receivedAt);
}

/** The feed's clock minus the device's, as fixed by the board. */
export const getFeedOffsetMs = (stopEventBoard: StopEventBoard | null): number =>
  getFeedNow(stopEventBoard, 0);

/** A feed offset as last drawn, and the device instant it was drawn at. */
export type SteadyFeedOffset = { offsetMs: number; deviceNow: number };

/** A drawn offset follows a board's at most this fast against device time, so it never runs back. */
const FEED_OFFSET_SLEW_RATE = 0.1;
/** Further than this, a board's offset is taken at once: the device slept or its clock moved. */
const FEED_OFFSET_SNAP_MS = 10_000;

/**
 * The offset to draw with: the board's, approached slowly from the one drawn before, so the feed
 * clock neither steps back nor jumps whenever a board re-fixes it.
 */
export function getSteadyFeedOffset(
  previous: SteadyFeedOffset | undefined,
  boardOffsetMs: number,
  deviceNow: number,
): SteadyFeedOffset {
  if (!previous || Math.abs(boardOffsetMs - previous.offsetMs) > FEED_OFFSET_SNAP_MS)
    return { offsetMs: boardOffsetMs, deviceNow };
  const allowance = Math.max(0, deviceNow - previous.deviceNow) * FEED_OFFSET_SLEW_RATE;
  const change = Math.min(allowance, Math.max(-allowance, boardOffsetMs - previous.offsetMs));
  return {
    offsetMs: previous.offsetMs + change,
    deviceNow: Math.max(deviceNow, previous.deviceNow),
  };
}

/** How long ago the board was read, on the feed's clock, so a wrong device clock cancels out. */
export function getBoardAgeMs(stopEventBoard: StopEventBoard | null, feedNow: number): number {
  if (!stopEventBoard || stopEventBoard.dataStatus !== "live") return 0;
  const feedUpdatedAt = Date.parse(stopEventBoard.feedUpdatedAt);
  return Number.isFinite(feedUpdatedAt) ? Math.max(0, feedNow - feedUpdatedAt) : 0;
}

/**
 * The instant a departure is expected at, so countdown and printed time agree: the prediction
 * (`EstimatedTime`), else the timetable shifted by a stated delay, else the timetable.
 */
export function findExpectedDepartureInstant(
  timetabledDepartureTime: string,
  estimatedDepartureTime: string | undefined,
  delayMinutes: number | undefined,
): number | undefined {
  const estimated = estimatedDepartureTime ? Date.parse(estimatedDepartureTime) : Number.NaN;
  if (Number.isFinite(estimated)) return estimated;
  const timetabled = Date.parse(timetabledDepartureTime);
  return Number.isFinite(timetabled) ? timetabled + (delayMinutes ?? 0) * 60_000 : undefined;
}

/** The feed's clock truncated to the minute, as stop displays count. */
const truncateToFeedMinute = (feedNow: number): number => Math.floor(feedNow / 60_000) * 60_000;

/** Seconds left until a prediction stated to the second; `undefined` for any other row. */
export function getCountdownSeconds(stopEvent: StopEvent, feedNow: number): number | undefined {
  if (!stopEvent.isEstimatedToTheSecond || !stopEvent.estimatedDepartureTime) return undefined;
  const due = Date.parse(stopEvent.estimatedDepartureTime);
  return Number.isFinite(due) ? Math.max(0, Math.floor((due - feedNow) / 1_000)) : undefined;
}

/**
 * Minutes left until the expected instant, counted live rather than from the feed's stale
 * countdown.
 */
export function getCountdownMinutes(stopEvent: StopEvent, feedNow: number): number {
  const due = findExpectedDepartureInstant(
    stopEvent.timetabledDepartureTime,
    stopEvent.estimatedDepartureTime,
    stopEvent.delayMinutes,
  );
  // Without a time to count from, the feed's own countdown.
  if (due === undefined) return stopEvent.minutesUntilDeparture;
  return Math.max(0, Math.floor((due - truncateToFeedMinute(feedNow)) / 60_000));
}
