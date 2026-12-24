/** How trams are drawn behind the capsule of the stop they stand at. */
import type { ZentrumSchematicVehicle } from "./zentrum-schematic";
import type { ZentrumSchematicLabel } from "./zentrum-schematic-labels";
import { getZentrumSchematicStopId } from "./zentrum-schematic-plan";

/** Whether a tram stands on a capsule; one crossing between two capsules of a stop does not. */
export const isZentrumVehicleOnCapsule = ({
  path,
  progress,
}: Pick<ZentrumSchematicVehicle, "path" | "progress">): boolean =>
  path.points.length === 1 || progress === 0 || progress === 1;

/** What covers a tram's middle: its stop's capsule, wider where the stop is opened. */
export const getZentrumVehicleCover = (
  vehicle: ZentrumSchematicVehicle,
  selectedStopId: string | undefined,
): "capsule" | "opened" | undefined => {
  if (!isZentrumVehicleOnCapsule(vehicle)) return undefined;
  const node = vehicle.progress === 1 ? vehicle.to : vehicle.from;
  return selectedStopId !== undefined && getZentrumSchematicStopId(node.id) === selectedStopId
    ? "opened"
    : "capsule";
};

const toRadians = (degrees: number) => (degrees * Math.PI) / 180;

/** The trams standing on one lane of a capsule with another facing the other way. */
export function findZentrumFacingVehicleIds(
  vehicles: readonly ZentrumSchematicVehicle[],
  trackWidth: number,
): ReadonlySet<string> {
  const standing = vehicles.filter(isZentrumVehicleOnCapsule);
  const facing = new Set<string>();
  for (const [index, a] of standing.entries()) {
    for (const b of standing.slice(index + 1)) {
      if (
        Math.hypot(a.x - b.x, a.y - b.y) < trackWidth / 2 &&
        Math.cos(toRadians(a.angle - b.angle)) < 0
      )
        facing.add(a.id).add(b.id);
    }
  }
  return facing;
}

/**
 * Where a tram's tag hangs: above it, or below where the nearest stop's name stands above. The tags
 * of facing trams part towards their noses.
 */
export const getZentrumTagPlace = (
  angle: number,
  { isFacing, labelSide }: { isFacing: boolean; labelSide?: ZentrumSchematicLabel["side"] },
): { shiftPercent: number; isBelow: boolean } => {
  const across = Math.cos(toRadians(angle));
  if (isFacing && Math.abs(across) < 0.5)
    return { shiftPercent: 0, isBelow: Math.sin(toRadians(angle)) > 0 };
  return {
    shiftPercent: isFacing ? Math.sign(across) * 55 : 0,
    isBelow: labelSide?.startsWith("above") ?? false,
  };
};
