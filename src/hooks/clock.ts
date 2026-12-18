import { useEffect, useState } from "react";
import {
  getFeedNow,
  getFeedOffsetMs,
  getSteadyFeedOffset,
  type SteadyFeedOffset,
} from "../lib/feed-clock";
import type { StopEventBoard } from "../data/transit-types";
import { isVisibleResumeEvent, type ResumeEventType } from "./refresh-backoff";

const VEHICLE_TICK_MS = 1_000;
/** Fine enough that a countdown turns over within seconds of its minute. */
const FEED_CLOCK_TICK_MS = 5_000;

/**
 * A wall clock ticking on each minute boundary, so the shown minute changes when the real one does.
 */
export function useCurrentTime(): Date {
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    let timer = 0;
    const tick = () => {
      const current = new Date();
      setNow(current);
      // A few milliseconds past the boundary, so a rounding error cannot land the tick early.
      timer = window.setTimeout(
        tick,
        60_000 - (current.getSeconds() * 1_000 + current.getMilliseconds()) + 50,
      );
    };
    tick();
    return () => window.clearTimeout(timer);
  }, []);

  return now;
}

/**
 * A clock that ticks only while the page is visible, reading the time at once on return (via
 * `visibilitychange`, `pageshow` or `focus`, since resumed home-screen apps may skip the first).
 */
function useClockTick(intervalMs: number, isEnabled = true): number {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!isEnabled) return;
    let timer = 0;
    let resumeTimer = 0;
    const start = (resumeEventType?: ResumeEventType) => {
      window.clearInterval(timer);
      setNow(Date.now());
      if (
        document.visibilityState === "hidden" &&
        (!resumeEventType || !isVisibleResumeEvent(resumeEventType, document.visibilityState))
      )
        return;
      timer = window.setInterval(() => setNow(Date.now()), intervalMs);
    };
    // Read a tick later, when the document's state matches the event.
    const resume = (event: Event) => {
      const eventType = event.type as ResumeEventType;
      window.clearTimeout(resumeTimer);
      resumeTimer = window.setTimeout(() => start(eventType));
    };

    start();
    window.addEventListener("visibilitychange", resume);
    window.addEventListener("pageshow", resume);
    window.addEventListener("focus", resume);
    return () => {
      window.clearInterval(timer);
      window.clearTimeout(resumeTimer);
      window.removeEventListener("visibilitychange", resume);
      window.removeEventListener("pageshow", resume);
      window.removeEventListener("focus", resume);
    };
  }, [intervalMs, isEnabled]);

  return now;
}

/** The feed's clock, ticking: the device tick shifted by the board's fixed offset. */
export function useFeedNow(stopEventBoard: StopEventBoard | null): number {
  return getFeedNow(stopEventBoard, useClockTick(FEED_CLOCK_TICK_MS));
}

/** The device clock on the countdown cadence, for the age of readings (device timestamps). */
export function useDeviceNow(): number {
  return useClockTick(FEED_CLOCK_TICK_MS);
}

/**
 * One drawn feed offset for every view's vehicles, so a mark is timed alike wherever it is drawn.
 * Advancing it twice for one device instant changes nothing, so a repeated render is harmless.
 */
const vehicleFeedOffset = (() => {
  let drawn: SteadyFeedOffset | undefined;
  return (boardOffsetMs: number | undefined, deviceNow: number): number => {
    drawn = getSteadyFeedOffset(drawn, boardOffsetMs ?? drawn?.offsetMs ?? 0, deviceNow);
    return drawn.offsetMs;
  };
})();

/**
 * A finer feed clock for vehicle positions, so marks move between refreshes. Shared and steady:
 * a new board's offset is approached gradually (`getSteadyFeedOffset`).
 */
export function useVehicleFeedNow(
  enabled = true,
  stopEventBoard: StopEventBoard | null = null,
  { isAnimated = true }: { isAnimated?: boolean } = {},
): number {
  const deviceNow = useClockTick(isAnimated ? VEHICLE_TICK_MS : FEED_CLOCK_TICK_MS, enabled);
  // Placements compare against the feed's call times, so this must be the feed's clock.
  // A view without a live board keeps the offset another view's board set.
  const boardOffsetMs =
    stopEventBoard?.dataStatus === "live" ? getFeedOffsetMs(stopEventBoard) : undefined;
  return deviceNow + vehicleFeedOffset(boardOffsetMs, deviceNow);
}
