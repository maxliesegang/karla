import { isExceptionalOperationNote } from "../data/operational-exceptions";
import type { StopEvent, StopPlacePart } from "../data/transit-types";
import { findSharedBay, findSharedBayKind, formatBayText, formatSpokenBayText } from "./bay-naming";
import type { StopServiceCorridor } from "./stop-corridors";
import {
  getVehicleAccessLabel,
  isUnmonitoredStopEvent,
  UNMONITORED_LABEL,
} from "./stop-event-presentation";

/** What a direction states once for the journeys it shows, so they need not repeat it. */
export type CorridorCaption = {
  /** Where to stand, as far as every journey shares it: `Vorplatz · Gleis 23`, or `Oben`. */
  boardingText?: string;
  spokenBoardingText?: string;
  /** Whether one bay holds for every journey; otherwise each states its own. */
  hasSharedBay: boolean;
  /** The operator's notes every running journey carries. */
  notes: string[];
  /** Warnings every running journey carries. */
  warnings: string[];
};

/** What one journey states under its countdown. */
export type CorridorStopEventNotes = { notes: string[]; warnings: string[] };

/** The countdown already says "entfällt", so a cancelled journey warns of nothing else. */
function getStopEventWarnings(stopEvent: StopEvent): string[] {
  if (stopEvent.status === "cancelled") return [];
  const { serviceNote } = stopEvent;
  const operation = isExceptionalOperationNote(serviceNote)
    ? serviceNote
    : stopEvent.status === "diverted"
      ? "Umleitung"
      : undefined;
  return [operation, getVehicleAccessLabel(stopEvent)].filter((warning): warning is string =>
    Boolean(warning),
  );
}

/** The operator's note where it is no warning; a cancelled journey's is its reason. */
function getOperatorNotes(stopEvent: StopEvent): string[] {
  const { serviceNote, status } = stopEvent;
  if (!serviceNote) return [];
  return status === "cancelled" || !isExceptionalOperationNote(serviceNote) ? [serviceNote] : [];
}

/** What two or more running journeys state, where all of them do. */
function findShared(
  stopEvents: readonly StopEvent[],
  getStatements: (stopEvent: StopEvent) => string[],
): string[] {
  const running = stopEvents.filter(({ status }) => status !== "cancelled");
  if (running.length < 2) return [];
  const [first, ...rest] = running.map(getStatements);
  return first.filter((statement) => rest.every((statements) => statements.includes(statement)));
}

export function getCorridorCaption(
  stopEvents: readonly StopEvent[],
  /** The stop place's parts; empty where the board is read at one. */
  parts: readonly StopPlacePart[],
): CorridorCaption {
  const bayKind = findSharedBayKind(stopEvents);
  const bay = findSharedBay(stopEvents);
  const partNames = new Set(
    stopEvents.map(
      ({ boardingStopPointId }) =>
        parts.find(({ stopPointId }) => stopPointId === boardingStopPointId)?.name,
    ),
  );
  const partName = partNames.size === 1 ? [...partNames][0] : undefined;
  return {
    boardingText:
      [partName, bay && formatBayText(bay, bayKind)].filter(Boolean).join(" · ") || undefined,
    spokenBoardingText:
      [partName, bay && formatSpokenBayText(bay, bayKind)].filter(Boolean).join(", ") || undefined,
    hasSharedBay: bay !== undefined,
    notes: findShared(stopEvents, getOperatorNotes),
    warnings: findShared(stopEvents, getStopEventWarnings),
  };
}

/** Only what neither the direction's heading nor its caption says of this journey. */
export function getCorridorStopEventNotes(
  stopEvent: StopEvent,
  corridor: Pick<StopServiceCorridor, "destinationNoteById">,
  caption: Pick<CorridorCaption, "hasSharedBay" | "notes" | "warnings">,
): CorridorStopEventNotes {
  return {
    notes: [
      corridor.destinationNoteById.get(stopEvent.id),
      !caption.hasSharedBay && stopEvent.bay
        ? formatBayText(stopEvent.bay, stopEvent.bayKind)
        : undefined,
      isUnmonitoredStopEvent(stopEvent) ? UNMONITORED_LABEL : undefined,
      ...getOperatorNotes(stopEvent).filter((note) => !caption.notes.includes(note)),
    ].filter((note): note is string => Boolean(note)),
    warnings: getStopEventWarnings(stopEvent).filter(
      (warning) => !caption.warnings.includes(warning),
    ),
  };
}
