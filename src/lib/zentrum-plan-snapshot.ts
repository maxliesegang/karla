/**
 * The dated journeys the last settled Zentrum plan was laid out from, kept on the device so the next
 * visit opens on that plan instead of watching it assemble line by line. Only the layout reads them:
 * no vehicle is ever drawn from a kept journey.
 */
import type { StopEvent } from "../data/transit-types";
import { isZentrumStop } from "../data/zentrum-stops";
import { network } from "../networks/network";
import { readStorage } from "./stored-preference";

const ZENTRUM_PLAN_SNAPSHOT_KEY = `karla:zentrum-plan:${network.id}`;

/**
 * Calls kept either side of a Zentrum call. The layout reads only adjacent calls (headings, arms,
 * turnaround pairs); two keep a turnaround pair just outside the plan whole.
 */
const NEIGHBOR_CALLS = 2;

/** A journey cut to its Zentrum calls and their neighbours, or nothing if it never enters. */
export function trimToZentrumCalls(stopEvent: StopEvent): StopEvent | undefined {
  const calls = stopEvent.calls ?? [];
  const inside = calls.map((call) => isZentrumStop(call.stopPlaceId));
  const kept = calls.filter((_, index) =>
    inside.slice(Math.max(0, index - NEIGHBOR_CALLS), index + NEIGHBOR_CALLS + 1).some(Boolean),
  );
  return kept.some((call) => isZentrumStop(call.stopPlaceId))
    ? { ...stopEvent, calls: kept }
    : undefined;
}

export function serializeZentrumPlanSnapshot(stopEvents: readonly StopEvent[]): string {
  return JSON.stringify(stopEvents.flatMap((stopEvent) => trimToZentrumCalls(stopEvent) ?? []));
}

/** The kept journeys, or nothing for anything missing or not shaped like journeys. */
export function parseZentrumPlanSnapshot(stored: string | null): readonly StopEvent[] | undefined {
  if (stored === null) return undefined;
  try {
    const parsed: unknown = JSON.parse(stored);
    if (
      !Array.isArray(parsed) ||
      parsed.length === 0 ||
      !parsed.every(
        (entry) =>
          typeof entry === "object" &&
          entry !== null &&
          typeof entry.lineId === "string" &&
          Array.isArray(entry.calls),
      )
    )
      return undefined;
    return parsed as StopEvent[];
  } catch {
    return undefined;
  }
}

export const zentrumPlanSnapshot = {
  read(): readonly StopEvent[] | undefined {
    try {
      return parseZentrumPlanSnapshot(readStorage()?.getItem(ZENTRUM_PLAN_SNAPSHOT_KEY) ?? null);
    } catch {
      return undefined;
    }
  },
  write(stopEvents: readonly StopEvent[]): void {
    try {
      readStorage()?.setItem(ZENTRUM_PLAN_SNAPSHOT_KEY, serializeZentrumPlanSnapshot(stopEvents));
    } catch {
      // Over quota or refused: the next visit assembles the plan as before.
    }
  },
};
