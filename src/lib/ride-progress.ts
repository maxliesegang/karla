import type { Call } from "../data/transit-types";
import { getRidePosition, type RidePositionFix } from "./ride-position";
import { countStops, getCallInstant, isFurtherBayCall } from "./calls";

/**
 * Where a ride has got to: the next stop, minutes to it, stops to the Ausstieg. A call is past once
 * the vehicle is due to have left it, as in the line diagram. Until it has left the boarding stop,
 * the rider is waiting there and the calls before it are not the ride's. Where the rider's position
 * is placed, it decides the next call and remaining distance; the timetable turns that into minutes.
 * Otherwise the feed's schedule decides, and `source` says which.
 */

/** While boarding, where the vehicle is: the stop it runs towards before it reaches the rider. */
export type RideApproach = {
  call: Call;
  callIndex: number;
  /** Stops it still calls at before the boarding stop, `call` included. */
  stopsToBoarding: number;
};

export type RideProgress = {
  /** The vehicle has not yet left the boarding stop, which is `nextCall`. */
  isBoarding: boolean;
  /** While boarding, until the rider's stop is the vehicle's next. */
  approach?: RideApproach;
  /** Which source this reading came from. */
  source: "position" | "schedule";
  /** Metres to the next call, where the position placed the vehicle. */
  metersToNextCall?: number;
  /** The call ahead; none once the last is behind. */
  nextCall?: Call;
  /** Minutes until that call, from the feed's clock. */
  minutesToNextCall?: number;
  /** Calls already made. */
  passedCallCount: number;
  /** The Ausstieg, while still ahead. */
  alightingCall?: Call;
  /** Stops before the Ausstieg, the next one and the Ausstieg included. */
  stopsToAlighting?: number;
  /** The Ausstieg is next: time to stand up. */
  isAlightingNext: boolean;
  /** The Ausstieg is behind, or the journey has made its last call. */
  isFinished: boolean;
  /** Where the ride ended. */
  finalCall?: Call;
};

/**
 * Minutes to the next call: the remaining share of the link at the timetable's pace; none untimed.
 */
function getMinutesFromLinkProgress(
  calls: readonly Call[],
  nextCallIndex: number,
  linkProgress: number,
): number | undefined {
  const departure = getCallInstant(calls[nextCallIndex - 1], "departure");
  const arrival = getCallInstant(calls[nextCallIndex], "arrival");
  if (departure === undefined || arrival === undefined) return undefined;
  const linkDuration = arrival - departure;
  if (!(linkDuration > 0)) return undefined;
  return Math.max(0, Math.round((linkDuration * (1 - linkProgress)) / 60_000));
}

/** A ride's options besides its calls. */
export type RideProgressOptions = {
  /** Where the rider boards. */
  originStopId?: string;
  /** The rider's Ausstieg. */
  alightingStopId?: string;
  /** The rider's position, where granted and fresh. */
  fix?: RidePositionFix;
};

export function getRideProgress(
  calls: readonly Call[],
  feedNow: number,
  { originStopId, alightingStopId, fix }: RideProgressOptions = {},
): RideProgress {
  // An untimed call is neither past nor ahead.
  const isPast = (call: Call) => {
    const instant = getCallInstant(call);
    return instant !== undefined && feedNow > instant;
  };

  const timetabledNextIndex = calls.findIndex((call) => !isPast(call));
  const originStartIndex = originStopId
    ? calls.findIndex((call) => call.stopPlaceId === originStopId)
    : -1;
  let originIndex = originStartIndex;
  // A stop called at bay after bay (Europaplatz `Gleis 3`, then `Gleis 5`) is boarded until the last.
  while (originIndex >= 0 && isFurtherBayCall(calls, originIndex + 1)) originIndex += 1;
  const isBoarding = timetabledNextIndex >= 0 && timetabledNextIndex <= originIndex;
  // A fix cannot extend a ride past its last call, and on the platform it says only where the rider stands.
  const fixPosition =
    fix && timetabledNextIndex >= 0 && !isBoarding
      ? getRidePosition(calls, fix, timetabledNextIndex)
      : null;
  const position = fixPosition && fixPosition.nextCallIndex > originIndex ? fixPosition : null;

  const nextIndex = isBoarding
    ? originIndex
    : position
      ? position.nextCallIndex
      : timetabledNextIndex;
  const passedCallCount = nextIndex < 0 ? calls.length : nextIndex;
  const nextCall = nextIndex < 0 ? undefined : calls[nextIndex];
  const nextCallInstant = getCallInstant(nextCall);
  const timetabledMinutes =
    nextCallInstant === undefined
      ? undefined
      : Math.max(0, Math.round((nextCallInstant - feedNow) / 60_000));
  const positionedMinutes = position
    ? getMinutesFromLinkProgress(calls, position.nextCallIndex, position.linkProgress)
    : undefined;
  const minutesToNextCall = position ? (positionedMinutes ?? timetabledMinutes) : timetabledMinutes;

  const alightingIndex = alightingStopId
    ? calls.findIndex((call, index) => index > originIndex && call.stopPlaceId === alightingStopId)
    : -1;
  const isAlightingPassed = alightingIndex >= 0 && alightingIndex < passedCallCount;
  const alightingCall =
    alightingIndex >= 0 && !isAlightingPassed ? calls[alightingIndex] : undefined;

  return {
    isBoarding,
    approach:
      isBoarding && timetabledNextIndex < originStartIndex
        ? {
            call: calls[timetabledNextIndex],
            callIndex: timetabledNextIndex,
            stopsToBoarding: countStops(calls, timetabledNextIndex, originStartIndex),
          }
        : undefined,
    // The next stop came from the fix, even if the minutes came from the timetable.
    source: position ? "position" : "schedule",
    metersToNextCall: position?.metersToNextCall,
    nextCall,
    minutesToNextCall: nextCall ? minutesToNextCall : undefined,
    passedCallCount,
    alightingCall,
    // Waiting, the boarding stop is not one to ride through.
    stopsToAlighting: alightingCall
      ? countStops(calls, isBoarding ? originIndex + 1 : passedCallCount, alightingIndex + 1)
      : undefined,
    isAlightingNext: Boolean(alightingCall) && !isBoarding && alightingIndex === passedCallCount,
    isFinished: isAlightingPassed || nextIndex < 0,
    finalCall: isAlightingPassed
      ? calls[alightingIndex]
      : nextIndex < 0
        ? calls[calls.length - 1]
        : undefined,
  };
}
