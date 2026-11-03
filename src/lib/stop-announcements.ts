import type { Call } from "../data/transit-types";
import { getCallInstant, isFurtherBayCall } from "./calls";
import type { RideProgress } from "./ride-progress";
import { formatStopCount } from "./text";

/**
 * What a ride says aloud. Waiting, each stop the vehicle heads for with the stops left until the
 * Einstieg, then its line and direction as the Einstieg comes next, so the rider knows which vehicle
 * to board. Aboard, the next stop once the vehicle has left the one before, as on board, and the
 * Ausstieg two stops out, as the next stop, and again shortly before it on a long link.
 */

export type StopAnnouncement = {
  /** Rises along the ride: two per call, the second the call shortly before arriving. */
  stage: number;
  text: string;
  /** The rider has to act at the next stop: board or get off. */
  vibrates: boolean;
};

/** The journey as said when it is about to arrive. */
export type AnnouncedJourney = { lineName: string; destinationText: string };

/** A link at least this long earns the Ausstieg a second call. */
const LONG_LINK_MS = 3 * 60_000;
/** How soon before the Ausstieg that second call comes, in the countdown's whole minutes. */
const IMMINENT_ALIGHTING_MINUTES = 1;

/** A feed name as said aloud: no bracketed bay or town (`Kronenplatz (U)`), abbreviations spelled out. */
export function getSpokenStopName(stopName: string): string {
  const spoken = stopName
    .replace(/\([^)]*\)/g, " ")
    .replace(/\s*\/\s*/g, ", ")
    .replace(/\bHbf\b\.?/g, " Hauptbahnhof")
    .replace(/\bBf\b\.?/g, "Bahnhof")
    .replace(/([sS])tr\.(?=\s|$)/g, "$1traße")
    .replace(/\s+/g, " ")
    .replace(/\s+,/g, ",")
    .trim();
  return spoken || stopName;
}

export function getStopAnnouncement(
  calls: readonly Call[],
  progress: RideProgress,
  journey: AnnouncedJourney,
): StopAnnouncement | undefined {
  if (progress.isFinished || !progress.nextCall) return undefined;
  return progress.isBoarding
    ? getBoardingAnnouncement(calls, progress, progress.nextCall, journey)
    : getRidingAnnouncement(calls, progress, progress.nextCall);
}

/** A later stage is news; so is the same stage newly worded, as when an Ausstieg is marked. */
export function isNewStopAnnouncement(
  previous: StopAnnouncement | undefined,
  next: StopAnnouncement,
): boolean {
  if (!previous) return true;
  return (
    next.stage > previous.stage || (next.stage === previous.stage && next.text !== previous.text)
  );
}

function getBoardingAnnouncement(
  calls: readonly Call[],
  { approach, passedCallCount }: RideProgress,
  originCall: Call,
  { lineName, destinationText }: AnnouncedJourney,
): StopAnnouncement | undefined {
  if (!approach) {
    return {
      stage: passedCallCount * 2,
      text: `Linie ${lineName} nach ${getSpokenStopName(destinationText)}. Nächster Halt: ${getSpokenStopName(originCall.stopName)}. Dein Einstieg.`,
      vibrates: true,
    };
  }
  if (isFurtherBayCall(calls, approach.callIndex)) return undefined;
  return {
    stage: approach.callIndex * 2,
    text: `Nächster Halt: ${getSpokenStopName(approach.call.stopName)}. Noch ${formatStopCount(approach.stopsToBoarding)} bis zum Einstieg.`,
    vibrates: false,
  };
}

function getRidingAnnouncement(
  calls: readonly Call[],
  {
    minutesToNextCall,
    passedCallCount,
    alightingCall,
    stopsToAlighting,
    isAlightingNext,
  }: RideProgress,
  nextCall: Call,
): StopAnnouncement | undefined {
  // A second bay of the stop just left (Europaplatz `Gleis 3`, then `Gleis 5`) is not a new stop.
  if (isFurtherBayCall(calls, passedCallCount)) return undefined;
  const stage = passedCallCount * 2;
  const name = getSpokenStopName(nextCall.stopName);
  if (isAlightingNext) {
    const isImminent =
      minutesToNextCall !== undefined &&
      minutesToNextCall <= IMMINENT_ALIGHTING_MINUTES &&
      isLongLink(calls, passedCallCount);
    return isImminent
      ? { stage: stage + 1, text: `Gleich: ${name}. Dein Ausstieg.`, vibrates: true }
      : { stage, text: `Nächster Halt: ${name}. Dein Ausstieg.`, vibrates: true };
  }
  const parts = [`Nächster Halt: ${name}.`];
  if (passedCallCount === calls.length - 1) parts.push("Endhaltestelle.");
  else if (alightingCall && stopsToAlighting === 2)
    parts.push(`Danach dein Ausstieg: ${getSpokenStopName(alightingCall.stopName)}.`);
  return { stage, text: parts.join(" "), vibrates: false };
}

function isLongLink(calls: readonly Call[], nextIndex: number): boolean {
  const departure = getCallInstant(calls[nextIndex - 1], "departure");
  const arrival = getCallInstant(calls[nextIndex], "arrival");
  return departure !== undefined && arrival !== undefined && arrival - departure >= LONG_LINK_MS;
}
