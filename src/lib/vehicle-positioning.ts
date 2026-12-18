import type { StopEvent, Call } from "../data/transit-types";
import {
  collapseTurnaroundCalls,
  isMonitoredDatedJourney,
  statesDatedJourneyEnd,
  statesDatedJourneyStart,
} from "./calls";
import { getCallShiftMs, getDatedJourneyTimeline } from "./dated-journey-timeline";
import { getDatedJourneyMarkKey } from "./journeys";

/** Shared vehicle motion from call times: revised station arrivals take priority over continuity. */

/**
 * What a mark is doing where it stands. `beforeStart` (a monitored dated journey due out of its
 * first stop) and `afterEnd` (a dated journey at its final stop) are weaker than `running`: no
 * vehicle was measured. Arrivals and their turning departures are never joined; the feed does not
 * publish that link.
 */
export type DatedJourneyPlacementPhase = "running" | "beforeStart" | "afterEnd";

/** Where a vehicle is: between two calling points, and how far along. */
export type DatedJourneyPlacement = {
  fromStopId: string;
  toStopId: string;
  /** 0 at the stop behind, 1 at the stop ahead. Stays at 0 while the vehicle is standing. */
  progress: number;
  phase: DatedJourneyPlacementPhase;
  /**
   * Whether the mark got here by travelling or by being put here (a first paint, a gap, a reading
   * elsewhere). Only travel is animated.
   */
  motion: DatedJourneyPlacementMotion;
  /** The mark's way along the current link, replaced only by a new reading or the next link. */
  trajectory?: DatedJourneySegmentTrajectory;
};

/** See `DatedJourneyPlacement.motion`. */
export type DatedJourneyPlacementMotion = "travelled" | "placed";

export type DatedJourneySegmentTrajectory = {
  startsAt: number;
  /** Monotonic samples every `PLAN_STEP_MS` from `startsAt`, the last at `arrivesAt`. */
  progresses: readonly number[];
  /** When the last sample is reached: the next stop, or the end of the plan's horizon. */
  arrivesAt: number;
  /** Feed-clock instant at which the accompanying placement was evaluated. */
  sampledAt: number;
};

/**
 * A dated journey unseen for this long has stopped being tracked; its next position starts fresh.
 */
const DATED_JOURNEY_MOTION_STALE_MS = 120_000;
/** Runs remembered for smoothing before the untouched ones are swept out. */
const DATED_JOURNEY_MOTION_CAPACITY = 256;
/** Progress within this of a target or a call counts as reaching it. */
const SETTLED_TOLERANCE = 0.005;
/** Resolution of a mark's plan. */
export const PLAN_STEP_MS = 1_000;
/** How long a mark plans ahead without a new reading. */
const PLAN_HORIZON_MS = 120_000;
/** A mark whose arrival has already passed catches up at one link in this long. */
const CATCH_UP_LINK_MS = 8_000;
/** A forward reading this many links away is placed rather than travelled to. */
const PLACEMENT_DISTANCE_LINKS = 2;
/**
 * A mark leaves this long after the stated departure, at most half the link: the feed confirms a
 * departure about 20 s after it (`docs/networks/kvv.md`).
 */
const DEPARTURE_HOLD_MS = 20_000;
/**
 * Where a call is stated only to the minute, a stand of at most a minute is drawn from the middle
 * of the arrival minute: within half a minute of the truth whether the feed rounds or truncates.
 */
const MINUTE_GRAIN_STAND_MS = 30_000;
/**
 * How long before a monitored dated journey is due out of its first stop it is drawn standing there
 * without a known arrival. Measured against the delayed departure, and long enough for line 3's
 * eleven-minute turn at Forststraße. A found turnaround (`standFrom`) can stand it longer.
 */
const DEPARTURE_STAND_LEAD_MS = 9 * 60_000;
/**
 * How long a dated journey keeps its mark at its final call, where the feed says it ends there.
 * Within the grace its observation is retained for (`lib/line-dated-journey-stop-events.ts`).
 */
const TERMINUS_STAND_MS = 90_000;

const clampUnit = (value: number) => Math.min(1, Math.max(0, value));

type TimedCall = { stopId: string; arrival: number; departure: number };

/** Placement adds a bounded dwell grace to the shared expected timeline. */
function getTimedCalls(stopEvent: StopEvent): {
  calls: TimedCall[];
  originStatedShift: number | undefined;
} {
  const localCalls = collapseTurnaroundCalls(stopEvent.calls ?? []).filter(
    (call) => call.stopPlaceId,
  );
  const timeline = getDatedJourneyTimeline(localCalls);
  const first = timeline[0]?.call;
  const originShift = first && getCallShiftMs(first, "departure");
  const originStatedShift = originShift !== undefined && originShift > 0 ? originShift : undefined;
  const timed: TimedCall[] = timeline.map(({ call, arrival, departure }) => ({
    stopId: call.stopPlaceId ?? "",
    arrival,
    departure,
  }));
  if (isMinuteGrain(localCalls)) {
    for (const here of timed.slice(1, -1)) {
      if (here.departure - here.arrival <= 60_000) {
        here.arrival = Math.max(here.arrival, here.departure - MINUTE_GRAIN_STAND_MS);
      }
    }
  }
  for (const [index, here] of timed.entries()) {
    const next = timed[index + 1];
    if (!next) break;
    here.departure += Math.min(DEPARTURE_HOLD_MS, Math.max(0, next.arrival - here.departure) / 2);
  }
  return { calls: timed, originStatedShift };
}

/** AVG publishes its timetable to the minute; VBK's has seconds. */
const isMinuteGrain = (calls: readonly Call[]): boolean =>
  calls.every((call) =>
    [call.timetabledArrivalTime, call.timetabledDepartureTime].every(
      (time) => time === undefined || Date.parse(time) % 60_000 === 0,
    ),
  );

function getStandingEnd(here: TimedCall): number {
  return Math.max(here.arrival, here.departure);
}

/** Where the feed says a dated journey begins and ends, as the stops those two calls resolve to. */
type DatedJourneyEndStops = { startStopId?: string; endStopId?: string };

/**
 * The dated journey's ends among the travelled calls, only where the feed states them: a reading
 * cut short ends mid-route, and a stand drawn there would park a mark where nothing terminates.
 */
function findDatedJourneyEndStops(stopEvent: StopEvent): DatedJourneyEndStops {
  const calls = stopEvent.calls ?? [];
  const firstCall = calls[0];
  const lastCall = calls[calls.length - 1];
  return {
    startStopId: statesDatedJourneyStart(firstCall) ? firstCall?.stopPlaceId : undefined,
    endStopId: statesDatedJourneyEnd(lastCall) ? lastCall?.stopPlaceId : undefined,
  };
}

type CallPositionContext = {
  isMonitored: boolean;
  hasWaitingMark: boolean;
  /** When the stand at the first stop began, where a turnaround has been found for it. */
  standFrom: number | undefined;
  /** Only the ends of the dated journey may carry a standing mark. */
  datedJourneyEnds: DatedJourneyEndStops;
  /** The delay the feed states for the first call itself; see `getTimedCalls`. */
  originStatedShift: number | undefined;
};

/**
 * Where the dated journey says the vehicle is, as one coordinate along its calls, and in which
 * phase.
 */
type DatedJourneyCallPosition = {
  position: number;
  phase: DatedJourneyPlacementPhase;
};

/**
 * Why a reading places nothing. `unplaceable` says nothing about the vehicle, so a drawn mark is
 * held; `finished` says the dated journey is over, so the mark is dropped.
 */
type EmptyReading = "unplaceable" | "finished";

function findCallPosition(
  calls: readonly TimedCall[],
  feedNow: number,
  {
    isMonitored,
    hasWaitingMark,
    standFrom,
    datedJourneyEnds,
    originStatedShift,
  }: CallPositionContext,
): DatedJourneyCallPosition | EmptyReading {
  if (calls.length < 2) return "unplaceable";
  const first = calls[0];
  const last = calls[calls.length - 1];
  // Standing at the first stop: within the lead before departure, or since its turnaround arrival.
  // A later re-stated departure keeps the stand, still bounded by the lead from the published
  // time, so the mark does not blink across the revision.
  if (feedNow < first.arrival) {
    if (first.stopId !== datedJourneyEnds.startStopId) return "unplaceable";
    const isDueOut =
      (isMonitored || hasWaitingMark) && first.departure - feedNow <= DEPARTURE_STAND_LEAD_MS;
    const isTurning = standFrom !== undefined && feedNow >= standFrom;
    const isStatedStand =
      isMonitored &&
      originStatedShift !== undefined &&
      first.departure - originStatedShift - feedNow <= DEPARTURE_STAND_LEAD_MS;
    return isDueOut || isTurning || isStatedStand
      ? { position: 0, phase: "beforeStart" }
      : "unplaceable";
  }
  // Past a last call the feed does not call the dated journey's end, the reading has only run out.
  const datedJourneyEndsHere = last.stopId === datedJourneyEnds.endStopId;

  if (feedNow > last.departure + TERMINUS_STAND_MS) {
    return datedJourneyEndsHere ? "finished" : "unplaceable";
  }

  // Inclusive, so a journey departing at this very instant can replace the arrival's mark.
  if (feedNow >= last.arrival && datedJourneyEndsHere) {
    return { position: calls.length - 1, phase: "afterEnd" };
  }

  for (let index = 0; index < calls.length - 1; index += 1) {
    const here = calls[index];
    const next = calls[index + 1];
    if (feedNow > next.arrival) continue;

    const standingEnd = getStandingEnd(here);
    if (feedNow <= standingEnd) return { position: index, phase: "running" };

    // The timed link; progress within it follows the shared motion curve.
    const run = next.arrival - standingEnd;
    return {
      position: index + (run > 0 ? clampUnit((feedNow - standingEnd) / run) : 1),
      phase: "running",
    };
  }

  // Past every link of a dated journey that does not end here: the calls ran out before the vehicle
  // did.
  return "unplaceable";
}

/**
 * The mark's way along one link: progress sampled every `PLAN_STEP_MS` from `startsAt`, ending at
 * the next stop or after `PLAN_HORIZON_MS`.
 */
type LinkPlan = { startsAt: number; arrivesAt: number; progresses: readonly number[] };

const getPlanProgress = (plan: LinkPlan, feedNow: number): number => {
  const { progresses } = plan;
  const offset = (feedNow - plan.startsAt) / PLAN_STEP_MS;
  if (offset <= 0) return progresses[0];
  if (feedNow >= plan.arrivesAt) return progresses[progresses.length - 1];
  const index = Math.floor(offset);
  const sampleAt = plan.startsAt + index * PLAN_STEP_MS;
  const nextAt = Math.min(plan.arrivesAt, sampleAt + PLAN_STEP_MS);
  return (
    progresses[index] +
    (progresses[index + 1] - progresses[index]) * ((feedNow - sampleAt) / (nextAt - sampleAt))
  );
};

/**
 * Arrive on time: a mark at a stop waits for its departure, then runs evenly to reach the next stop
 * at the stated arrival. It never runs backwards.
 */
function planLink(
  calls: readonly TimedCall[],
  index: number,
  startProgress: number,
  startsAt: number,
): LinkPlan {
  const leavesAt = startProgress <= 0 ? Math.max(startsAt, getStandingEnd(calls[index])) : startsAt;
  const arrival = calls[index + 1].arrival;
  const reachesAt =
    arrival > leavesAt ? arrival : leavesAt + (1 - startProgress) * CATCH_UP_LINK_MS;
  const arrivesAt = Math.min(reachesAt, startsAt + PLAN_HORIZON_MS);
  const progressAt = (at: number) =>
    at <= leavesAt || startProgress >= 1
      ? startProgress
      : Math.min(
          1,
          startProgress + ((1 - startProgress) * (at - leavesAt)) / (reachesAt - leavesAt),
        );
  const progresses: number[] = [];
  for (let at = startsAt; ; at += PLAN_STEP_MS) {
    progresses.push(progressAt(Math.min(at, arrivesAt)));
    if (at >= arrivesAt) break;
  }
  return { startsAt, arrivesAt, progresses };
}

type DatedJourneyMotion = {
  timelineKey: string;
  fromStopId: string;
  toStopId: string;
  plan: LinkPlan;
  shownAt: number;
  /**
   * When the dated journey last placed the vehicle. Bounds how long a mark is held over empty
   * readings, which `shownAt` cannot: it advances every tick.
   */
  readAt: number;
  shown: DatedJourneyPlacement;
};

/**
 * The marks painted so far, keyed by mark, so a refresh continues a mark's motion. The app keeps
 * one for every view (`hooks/dated-journey-motions.ts`), so a dated journey's mark is in one place
 * whichever view draws it.
 */
export type DatedJourneyMotions = Map<string, DatedJourneyMotion>;

export const createDatedJourneyMotions = (): DatedJourneyMotions => new Map();

function sweepDatedJourneyMotions(motions: DatedJourneyMotions, feedNow: number) {
  if (motions.size <= DATED_JOURNEY_MOTION_CAPACITY) return;
  for (const [key, motion] of motions) {
    if (feedNow - motion.shownAt > DATED_JOURNEY_MOTION_STALE_MS) motions.delete(key);
  }
  for (const key of motions.keys()) {
    if (motions.size <= DATED_JOURNEY_MOTION_CAPACITY) break;
    motions.delete(key);
  }
}

/** Newest last, so the sweep evicts the least recently used. */
function rememberMotion(motions: DatedJourneyMotions, key: string, motion: DatedJourneyMotion) {
  motions.delete(key);
  motions.set(key, motion);
}

const getTimelineKey = (calls: readonly TimedCall[]) =>
  calls.map(({ stopId, arrival, departure }) => `${stopId}:${arrival}:${departure}`).join("|");

function findLinkIndex(calls: readonly TimedCall[], fromStopId: string, toStopId: string): number {
  return calls.findIndex(
    (call, index) => call.stopId === fromStopId && calls[index + 1]?.stopId === toStopId,
  );
}

/** The plan read back at an instant, as an index into the calls and progress along that link. */
export const getDatedJourneyTrajectoryProgress = (
  trajectory: DatedJourneySegmentTrajectory,
  feedNow: number,
): number => getPlanProgress(trajectory, feedNow);

function placementFromPlan(
  calls: readonly TimedCall[],
  index: number,
  plan: LinkPlan,
  feedNow: number,
  readPhase: DatedJourneyPlacementPhase,
  motion: DatedJourneyPlacementMotion,
): DatedJourneyPlacement {
  const progress = getPlanProgress(plan, feedNow);
  const isAtFirstCall = index === 0 && progress <= SETTLED_TOLERANCE;
  const isAtLastCall = index === calls.length - 2 && progress >= 1 - SETTLED_TOLERANCE;
  const phase =
    (readPhase === "beforeStart" && isAtFirstCall) || (readPhase === "afterEnd" && isAtLastCall)
      ? readPhase
      : "running";
  const end = plan.arrivesAt;
  const finalProgress = plan.progresses[plan.progresses.length - 1];
  const trajectory: DatedJourneySegmentTrajectory | undefined =
    phase === "running" && end > feedNow && finalProgress > progress + SETTLED_TOLERANCE
      ? {
          startsAt: plan.startsAt,
          progresses: plan.progresses,
          arrivesAt: end,
          sampledAt: feedNow,
        }
      : undefined;
  return {
    fromStopId: calls[index].stopId,
    toStopId: calls[index + 1].stopId,
    progress,
    phase,
    motion,
    ...(trajectory ? { trajectory } : {}),
  };
}

/** Where a dated journey's mark is: travelling on from where it was shown, never backwards. */
export function getDatedJourneyPlacement(
  motions: DatedJourneyMotions,
  stopEvent: StopEvent,
  clockNow: number,
  standFrom?: number,
): DatedJourneyPlacement | null {
  const key = getDatedJourneyMarkKey(stopEvent);
  const previous = motions.get(key);
  // A mark's time never runs back: a clock a little behind the one it was shown at reads as that.
  const feedNow =
    previous &&
    clockNow < previous.shownAt &&
    previous.shownAt - clockNow < DATED_JOURNEY_MOTION_STALE_MS
      ? previous.shownAt
      : clockNow;
  if (previous?.shownAt === feedNow) return previous.shown;
  if (stopEvent.status === "cancelled") {
    motions.delete(key);
    return null;
  }

  const { calls, originStatedShift } = getTimedCalls(stopEvent);
  const context: CallPositionContext = {
    isMonitored: isMonitoredDatedJourney(stopEvent),
    hasWaitingMark: previous?.shown.phase === "beforeStart",
    standFrom,
    datedJourneyEnds: findDatedJourneyEndStops(stopEvent),
    originStatedShift,
  };
  const reading = findCallPosition(calls, feedNow, context);
  if (reading === "finished") {
    motions.delete(key);
    return null;
  }
  const timelineKey = getTimelineKey(calls);

  if (reading === "unplaceable") {
    // Held on its own plan: the reading says nothing about the vehicle.
    if (
      !previous ||
      feedNow - previous.readAt >= DATED_JOURNEY_MOTION_STALE_MS ||
      findLinkIndex(calls, previous.fromStopId, previous.toStopId) < 0
    ) {
      return null;
    }
    const shown: DatedJourneyPlacement = {
      ...previous.shown,
      progress: getPlanProgress(previous.plan, feedNow),
      phase: "running",
      motion: "travelled",
    };
    rememberMotion(motions, key, {
      ...previous,
      shownAt: feedNow,
      shown,
    });
    return shown;
  }

  // Where the drawn mark stands on this reading's calls, and since when a new plan would start.
  let drawn: { index: number; progress: number; from: number; isPlanCurrent: boolean } | undefined;
  if (previous && feedNow - previous.shownAt < DATED_JOURNEY_MOTION_STALE_MS) {
    const index = findLinkIndex(calls, previous.fromStopId, previous.toStopId);
    if (index >= 0) {
      const planEnd = previous.plan.arrivesAt;
      const from = Math.min(feedNow, planEnd);
      const progress = getPlanProgress(previous.plan, from);
      drawn =
        progress >= 1 && index + 1 < calls.length - 1
          ? { index: index + 1, progress: 0, from, isPlanCurrent: false }
          : {
              index,
              progress,
              from,
              isPlanCurrent: previous.timelineKey === timelineKey && planEnd > feedNow,
            };
    }
  }

  const readIndex = Math.min(calls.length - 2, Math.floor(reading.position));
  const readProgress = clampUnit(reading.position - readIndex);
  const distance = drawn ? reading.position - (drawn.index + drawn.progress) : undefined;
  let index: number;
  let plan: LinkPlan;
  let motion: DatedJourneyPlacementMotion;
  // A mark ahead of its reading always travels on; one behind is placed only when far behind.
  if (drawn && distance !== undefined && distance <= PLACEMENT_DISTANCE_LINKS) {
    index = drawn.index;
    plan =
      drawn.isPlanCurrent && previous
        ? previous.plan
        : planLink(calls, index, drawn.progress, drawn.from);
    motion = "travelled";
  } else {
    index = readIndex;
    plan = planLink(calls, index, readProgress, feedNow);
    motion = "placed";
  }

  if (getPlanProgress(plan, feedNow) >= 1 && index + 1 < calls.length - 1) {
    index += 1;
    plan = planLink(calls, index, 0, feedNow);
  }
  const shown = placementFromPlan(calls, index, plan, feedNow, reading.phase, motion);
  rememberMotion(motions, key, {
    timelineKey,
    fromStopId: shown.fromStopId,
    toStopId: shown.toStopId,
    plan,
    shownAt: feedNow,
    readAt: feedNow,
    shown,
  });
  sweepDatedJourneyMotions(motions, feedNow);
  return shown;
}

/** Soonest passage first, so a capped diagram keeps the marks a rider is about to care about. */
export function createSoonestPassageComparator(feedNow: number) {
  const wait = (stopEvent: StopEvent) =>
    Math.abs(Date.parse(stopEvent.timetabledDepartureTime) - feedNow);
  return (a: StopEvent, b: StopEvent) => wait(a) - wait(b);
}
