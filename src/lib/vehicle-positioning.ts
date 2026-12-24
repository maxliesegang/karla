import type { StopEvent, Call } from "../data/transit-types";
import {
  collapseTurnaroundCalls,
  isMonitoredDatedJourney,
  statesDatedJourneyEnd,
  statesDatedJourneyStart,
} from "./calls";
import { getCallShiftMs, getDatedJourneyTimeline } from "./dated-journey-timeline";
import { getDatedJourneyMarkKey } from "./journeys";

/**
 * Shared vehicle motion from call times: stated arrivals first, then forward travel, then the order
 * of vehicles on one link.
 */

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
   * Whether the mark got here by travelling, by changing places with another vehicle, or by being
   * put here (a first paint, a gap, a reading elsewhere). A placed mark is not animated.
   */
  motion: DatedJourneyPlacementMotion;
  /** The mark's way along the current link, replaced only by a new reading or the next link. */
  trajectory?: DatedJourneySegmentTrajectory;
};

/** See `DatedJourneyPlacement.motion`. */
export type DatedJourneyPlacementMotion = "travelled" | "exchanged" | "placed";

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
 * A mark leaves this long after the stated departure, at most half the link: between the feed's
 * late confirmation (about 20 s, `docs/networks/kvv.md`) and an even pace along the link.
 */
const DEPARTURE_HOLD_MS = 10_000;
/**
 * Vehicles on one link keep their order until the feed has the one behind arrive earlier by more
 * than this: predictions within it are often taken back.
 */
const ORDER_CONTRADICTION_MS = 30_000;
/** A vehicle kept behind another reaches the next stop this long after it. */
const FOLLOWING_GAP_MS = 5_000;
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

type TimedCall = { stopId: string; stopPointId?: string; arrival: number; departure: number };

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
    stopPointId: call.stopPointId,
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
type LinkPlan = {
  startsAt: number;
  arrivesAt: number;
  progresses: readonly number[];
  /** When the mark reaches the next stop, which may lie past the plan's horizon. */
  reachesAt: number;
};

const getPlanProgress = (plan: Omit<LinkPlan, "reachesAt">, feedNow: number): number => {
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
 * at the stated arrival, or at `notBefore` where another vehicle is ahead. It never runs backwards.
 */
function planLink(
  calls: readonly TimedCall[],
  index: number,
  startProgress: number,
  startsAt: number,
  notBefore = Number.NEGATIVE_INFINITY,
): LinkPlan {
  const leavesAt = startProgress <= 0 ? Math.max(startsAt, getStandingEnd(calls[index])) : startsAt;
  const arrival = Math.max(calls[index + 1].arrival, notBefore);
  const reachesAt =
    arrival > leavesAt ? arrival : leavesAt + (1 - startProgress) * CATCH_UP_LINK_MS;
  const arrivesAt = Math.min(reachesAt, startsAt + PLAN_HORIZON_MS);
  const progressAt = (at: number) =>
    at <= leavesAt || startProgress >= 1
      ? startProgress
      : at >= reachesAt
        ? 1
        : startProgress + ((1 - startProgress) * (at - leavesAt)) / (reachesAt - leavesAt);
  const progresses: number[] = [];
  for (let at = startsAt; ; at += PLAN_STEP_MS) {
    progresses.push(progressAt(Math.min(at, arrivesAt)));
    if (at >= arrivesAt) break;
  }
  return { startsAt, arrivesAt, progresses, reachesAt };
}

type DatedJourneyMotion = {
  timelineKey: string;
  fromStopId: string;
  toStopId: string;
  plan: LinkPlan;
  /** The earliest the mark may reach the next stop, behind the vehicle ahead on this link. */
  notBefore: number | undefined;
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

/** A dated journey to place, and since when a found turnaround has it standing at its first stop. */
export type DatedJourneyToPlace = { stopEvent: StopEvent; standFrom?: number };

/** Where a drawn mark stands on a new reading's calls, and since when a new plan would start. */
type DrawnMark = { index: number; progress: number; from: number; isPlanCurrent: boolean };

/** One dated journey's reading beside its drawn mark, before anything is planned. */
type JourneyInMotion = {
  key: string;
  feedNow: number;
  previous: DatedJourneyMotion | undefined;
  calls: readonly TimedCall[];
  timelineKey: string;
  reading: DatedJourneyCallPosition;
  drawn: DrawnMark | undefined;
};

/** What the other vehicles on its link ask of a mark. */
type OrderDecision = { isExchanged: boolean; notBefore: number | undefined };

function findDrawnMark(
  previous: DatedJourneyMotion | undefined,
  calls: readonly TimedCall[],
  timelineKey: string,
  feedNow: number,
): DrawnMark | undefined {
  if (!previous || feedNow - previous.shownAt >= DATED_JOURNEY_MOTION_STALE_MS) return undefined;
  const index = findLinkIndex(calls, previous.fromStopId, previous.toStopId);
  if (index < 0) return undefined;
  const planEnd = previous.plan.arrivesAt;
  const from = Math.min(feedNow, planEnd);
  const progress = getPlanProgress(previous.plan, from);
  return progress >= 1 && index + 1 < calls.length - 1
    ? { index: index + 1, progress: 0, from, isPlanCurrent: false }
    : {
        index,
        progress,
        from,
        isPlanCurrent: previous.timelineKey === timelineKey && planEnd > feedNow,
      };
}

/** Reads a dated journey, or places it at once where its reading leaves nothing to plan. */
function readJourney(
  motions: DatedJourneyMotions,
  { stopEvent, standFrom }: DatedJourneyToPlace,
  clockNow: number,
): { settled: DatedJourneyPlacement | null } | { journey: JourneyInMotion } {
  const key = getDatedJourneyMarkKey(stopEvent);
  const previous = motions.get(key);
  // A mark's time never runs back: a clock a little behind the one it was shown at reads as that.
  const feedNow =
    previous &&
    clockNow < previous.shownAt &&
    previous.shownAt - clockNow < DATED_JOURNEY_MOTION_STALE_MS
      ? previous.shownAt
      : clockNow;
  if (previous?.shownAt === feedNow) return { settled: previous.shown };
  if (stopEvent.status === "cancelled") {
    motions.delete(key);
    return { settled: null };
  }

  const { calls, originStatedShift } = getTimedCalls(stopEvent);
  const reading = findCallPosition(calls, feedNow, {
    isMonitored: isMonitoredDatedJourney(stopEvent),
    hasWaitingMark: previous?.shown.phase === "beforeStart",
    standFrom,
    datedJourneyEnds: findDatedJourneyEndStops(stopEvent),
    originStatedShift,
  });
  if (reading === "finished") {
    motions.delete(key);
    return { settled: null };
  }
  if (reading === "unplaceable") {
    // Held on its own plan: the reading says nothing about the vehicle.
    if (
      !previous ||
      feedNow - previous.readAt >= DATED_JOURNEY_MOTION_STALE_MS ||
      findLinkIndex(calls, previous.fromStopId, previous.toStopId) < 0
    ) {
      return { settled: null };
    }
    const shown: DatedJourneyPlacement = {
      ...previous.shown,
      progress: getPlanProgress(previous.plan, feedNow),
      phase: "running",
      motion: "travelled",
    };
    rememberMotion(motions, key, { ...previous, shownAt: feedNow, shown });
    return { settled: shown };
  }
  const timelineKey = getTimelineKey(calls);
  return {
    journey: {
      key,
      feedNow,
      previous,
      calls,
      timelineKey,
      reading,
      drawn: findDrawnMark(previous, calls, timelineKey, feedNow),
    },
  };
}

/** The link a mark is drawn on, by stop points: a tunnel and the street above are two links. */
function getDrawnLinkKey({ calls, drawn }: JourneyInMotion): string | undefined {
  if (!drawn) return undefined;
  const pointOf = (call: TimedCall) => call.stopPointId ?? call.stopId;
  return `${pointOf(calls[drawn.index])}>${pointOf(calls[drawn.index + 1])}`;
}

const getDrawnProgress = ({ drawn }: JourneyInMotion): number => drawn?.progress ?? 0;

/** The stated arrival at the end of the drawn link. */
const getStatedArrival = ({ calls, drawn }: JourneyInMotion): number =>
  drawn ? calls[drawn.index + 1].arrival : Number.NaN;

/** Where the reading has the vehicle, in links from the start of the drawn one. */
const getReadProgress = ({ reading, drawn }: JourneyInMotion): number =>
  reading.position - (drawn?.index ?? 0);

/** Whether the mark is away from the stop behind; vehicles standing together have no order. */
const isAheadOf = (ahead: JourneyInMotion, behind: JourneyInMotion): boolean =>
  getDrawnProgress(ahead) > getDrawnProgress(behind) + SETTLED_TOLERANCE;

/** The feed has the drawn order wrong: the vehicle behind is ahead by now, and arrives well before. */
const isOrderContradicted = (ahead: JourneyInMotion, behind: JourneyInMotion): boolean =>
  isAheadOf(ahead, behind) &&
  getStatedArrival(ahead) - getStatedArrival(behind) > ORDER_CONTRADICTION_MS &&
  getReadProgress(behind) > getReadProgress(ahead);

/** Journeys drawn on one link, the foremost first. */
function groupByDrawnLink(journeys: readonly JourneyInMotion[]): JourneyInMotion[][] {
  const groups = new Map<string, JourneyInMotion[]>();
  for (const journey of journeys) {
    const linkKey = getDrawnLinkKey(journey) ?? journey.key;
    const group = groups.get(linkKey);
    if (group) group.push(journey);
    else groups.set(linkKey, [journey]);
  }
  return [...groups.values()].map((group) =>
    group.sort((a, b) => getDrawnProgress(b) - getDrawnProgress(a)),
  );
}

/** Plans a mark on from where it is drawn, or from its reading where it cannot travel there. */
function settleJourney(
  motions: DatedJourneyMotions,
  { key, feedNow, previous, calls, timelineKey, reading, drawn }: JourneyInMotion,
  { isExchanged, notBefore }: OrderDecision,
): DatedJourneyMotion {
  const distance = drawn ? reading.position - (drawn.index + drawn.progress) : undefined;
  let index: number;
  let plan: LinkPlan;
  let motion: DatedJourneyPlacementMotion;
  // A mark ahead of its reading always travels on; one behind is placed only when far behind.
  if (drawn && !isExchanged && distance !== undefined && distance <= PLACEMENT_DISTANCE_LINKS) {
    index = drawn.index;
    plan =
      previous && drawn.isPlanCurrent && previous.notBefore === notBefore
        ? previous.plan
        : planLink(calls, index, drawn.progress, drawn.from, notBefore);
    motion = "travelled";
  } else {
    index = Math.min(calls.length - 2, Math.floor(reading.position));
    plan = planLink(calls, index, clampUnit(reading.position - index), feedNow);
    motion =
      isExchanged && Math.abs(distance ?? 0) <= PLACEMENT_DISTANCE_LINKS ? "exchanged" : "placed";
  }

  if (getPlanProgress(plan, feedNow) >= 1 && index + 1 < calls.length - 1) {
    index += 1;
    plan = planLink(calls, index, 0, feedNow);
  }
  const shown = placementFromPlan(calls, index, plan, feedNow, reading.phase, motion);
  const settled: DatedJourneyMotion = {
    timelineKey,
    fromStopId: shown.fromStopId,
    toStopId: shown.toStopId,
    plan,
    notBefore: motion === "travelled" && index === drawn?.index ? notBefore : undefined,
    shownAt: feedNow,
    readAt: feedNow,
    shown,
  };
  rememberMotion(motions, key, settled);
  return settled;
}

/** Settles one link's marks, foremost first, so each is planned behind the one ahead. */
function settleLink(
  motions: DatedJourneyMotions,
  group: readonly JourneyInMotion[],
  settle: (journey: JourneyInMotion, shown: DatedJourneyPlacement) => void,
) {
  const exchanged = new Set<JourneyInMotion>();
  for (const [position, behind] of group.entries()) {
    for (const ahead of group.slice(0, position)) {
      if (isOrderContradicted(ahead, behind)) exchanged.add(ahead).add(behind);
    }
  }
  // The nearest ahead first.
  const settledAhead: { journey: JourneyInMotion; motion: DatedJourneyMotion }[] = [];
  for (const journey of group) {
    const isExchanged = exchanged.has(journey);
    const { previous, drawn, calls } = journey;
    // Kept once the vehicle ahead has arrived, so the one behind does not hurry in after it.
    const isOnSameLink = drawn !== undefined && previous?.fromStopId === calls[drawn.index].stopId;
    const leader = settledAhead.find((ahead) => isAheadOf(ahead.journey, journey));
    const notBefore = leader
      ? leader.motion.plan.reachesAt + FOLLOWING_GAP_MS
      : isOnSameLink
        ? previous.notBefore
        : undefined;
    const motion = settleJourney(motions, journey, { isExchanged, notBefore });
    settle(journey, motion.shown);
    // An exchanged mark has left its place in the order; the next tick orders it anew.
    if (!isExchanged && motion.shown.motion === "travelled")
      settledAhead.unshift({ journey, motion });
  }
}

/**
 * Where each dated journey's mark is, in the order given: travelling on from where it was shown and
 * never past the vehicle ahead. Where the feed clearly has two the other way round, both go to
 * their readings at once; only then may a mark move back.
 */
export function getDatedJourneyPlacements(
  motions: DatedJourneyMotions,
  journeysToPlace: readonly DatedJourneyToPlace[],
  feedNow: number,
): (DatedJourneyPlacement | null)[] {
  const placements = new Map<string, DatedJourneyPlacement | null>();
  const inMotion = new Map<string, JourneyInMotion>();
  const keys = journeysToPlace.map((toPlace) => {
    const key = getDatedJourneyMarkKey(toPlace.stopEvent);
    if (placements.has(key) || inMotion.has(key)) return key;
    const read = readJourney(motions, toPlace, feedNow);
    if ("journey" in read) inMotion.set(key, read.journey);
    else placements.set(key, read.settled);
    return key;
  });
  for (const group of groupByDrawnLink([...inMotion.values()])) {
    settleLink(motions, group, ({ key }, shown) => placements.set(key, shown));
  }
  sweepDatedJourneyMotions(motions, feedNow);
  return keys.map((key) => placements.get(key) ?? null);
}

/** Where a single dated journey's mark is, with no other vehicle to mind. */
export const getDatedJourneyPlacement = (
  motions: DatedJourneyMotions,
  stopEvent: StopEvent,
  feedNow: number,
  standFrom?: number,
): DatedJourneyPlacement | null =>
  getDatedJourneyPlacements(motions, [{ stopEvent, standFrom }], feedNow)[0];

/** Soonest passage first, so a capped diagram keeps the marks a rider is about to care about. */
export function createSoonestPassageComparator(feedNow: number) {
  const wait = (stopEvent: StopEvent) =>
    Math.abs(Date.parse(stopEvent.timetabledDepartureTime) - feedNow);
  return (a: StopEvent, b: StopEvent) => wait(a) - wait(b);
}
