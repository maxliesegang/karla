import {
  PLAN_STEP_MS,
  getDatedJourneyTrajectoryProgress,
  type DatedJourneyPlacementMotion,
  type DatedJourneySegmentTrajectory,
} from "./vehicle-positioning";

/**
 * One trajectory as Web Animation keyframes: the plan's samples (`vehicle-positioning.ts`) and each
 * boundary the drawing cares about. A revised plan starts from the painted value, correcting over a
 * few seconds; an exchange with another vehicle, over one.
 */

/** A revised prediction meets the painted marker over this short visual correction. */
export const TRAJECTORY_CORRECTION_MS = 3_000;
/** Two marks changing places cross quickly, to read as a correction rather than as overtaking. */
const EXCHANGE_CORRECTION_MS = 1_000;

export const getCorrectionMs = (motion: DatedJourneyPlacementMotion): number =>
  motion === "exchanged" ? EXCHANGE_CORRECTION_MS : TRAJECTORY_CORRECTION_MS;

/** The property a mark's position is stated in: its transform, or a stroke's dash offset. */
export type TrajectoryAnimationProperty = "transform" | "strokeDashoffset";

/**
 * Whether the painted value can seed the next animation. A dash offset is measured along its own
 * link's stretch, so on another link it would mean another place.
 */
export const canReuseAnimatedValue = (
  property: TrajectoryAnimationProperty,
  paintedLinkKey: string,
  linkKey: string,
): boolean => property === "transform" || paintedLinkKey === linkKey;

/** One keyframe of a WAAPI animation: the animated value, and when along the link it holds. */
export type TrajectoryKeyframe = { value: string; offset: number };

export type TrajectoryKeyframeOptions = {
  /** The trajectory the mark follows, as the placement sampled it. */
  trajectory: DatedJourneySegmentTrajectory;
  /** Feed-clock instant the animation starts at. */
  animationStartsAt: number;
  /** The animated property value at a progress. */
  getValue: (progress: number) => string | undefined;
  /** Progresses within the link whose crossings get their own keyframes. */
  boundaryProgresses?: readonly number[];
  /** The painted value, which a replan starts from. */
  paintedValue?: string;
  /** How long the painted value takes to meet the trajectory. */
  correctionMs?: number;
};

/** Keyframes from `animationStartsAt` to the next stop: distinct, in order, offsets ending at 1. */
export function getTrajectoryKeyframes({
  trajectory,
  animationStartsAt,
  getValue,
  boundaryProgresses = [],
  paintedValue,
  correctionMs = TRAJECTORY_CORRECTION_MS,
}: TrajectoryKeyframeOptions): TrajectoryKeyframe[] {
  const duration = trajectory.arrivesAt - animationStartsAt;
  if (duration <= 0) return [];
  const fromProgress = getDatedJourneyTrajectoryProgress(trajectory, animationStartsAt);
  const boundaryProgressesWithin = boundaryProgresses.filter(
    (progress) => progress > fromProgress && progress < 1,
  );
  const findPassageTime = (targetProgress: number) => {
    let before = animationStartsAt;
    let after = trajectory.arrivesAt;
    // The curve is monotonic, so a short binary search finds each boundary crossing.
    for (let pass = 0; pass < 24; pass += 1) {
      const middle = (before + after) / 2;
      if (getDatedJourneyTrajectoryProgress(trajectory, middle) < targetProgress) before = middle;
      else after = middle;
    }
    return (before + after) / 2;
  };
  const correctionEndsAt = paintedValue
    ? Math.min(trajectory.arrivesAt, animationStartsAt + correctionMs)
    : animationStartsAt;
  const sampleTimes = trajectory.progresses.map(
    (_, index) => trajectory.startsAt + index * PLAN_STEP_MS,
  );
  const times = [
    animationStartsAt,
    correctionEndsAt,
    ...sampleTimes,
    ...boundaryProgressesWithin.map(findPassageTime),
    trajectory.arrivesAt,
  ]
    .filter(
      (instant) =>
        (instant === animationStartsAt || instant >= correctionEndsAt) &&
        instant <= trajectory.arrivesAt,
    )
    .sort((left, right) => left - right)
    .filter((instant, index, all) => index === 0 || instant !== all[index - 1]);
  return times.flatMap((instant, index) => {
    const progress = getDatedJourneyTrajectoryProgress(trajectory, instant);
    const value = index === 0 && paintedValue ? paintedValue : getValue(progress);
    return value ? [{ value, offset: (instant - animationStartsAt) / duration }] : [];
  });
}
