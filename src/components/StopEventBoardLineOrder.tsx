import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import type { StopEvent, StopPlacePart } from "../data/transit-types";
import { classNames } from "../lib/class-names";
import {
  getStopEventAccessibilityLabel,
  getCountdownReading,
  type CountdownOptions,
  getDepartureTimeReading,
  isStopEventPinned,
  isStopEventSelected,
} from "../lib/stop-event-presentation";
import {
  getCorridorCaption,
  getCorridorStopEventNotes,
  type CorridorCaption,
  type CorridorStopEventNotes,
} from "../lib/corridor-captions";
import type { StopServiceCorridor, StopServiceCorridorLineGroup } from "../lib/stop-corridors";
import {
  getCorridorTermini,
  getShownCorridorPlaces,
  type StopServiceCorridorPlace,
} from "../lib/stop-corridor-way";
import { getStopEventOpenPath, navigateTo, routePaths } from "../routing";
import { useStoredPreference } from "../hooks/stored-preference";
import { appSettings } from "../lib/app-settings";
import type { LineSelection } from "../lib/line-bundles";
import { DepartureCountdown } from "./DepartureCountdown";
import { DepartureTime } from "./DepartureTime";
import { LineBadge } from "./LineBadge";

/**
 * Journeys per direction: the next one and two behind it answer "when, and how often". Always as
 * many columns, so the grid holds while the board fills.
 */
const CORRIDOR_COLUMN_COUNT = 3;

/**
 * One journey of a corridor as a compact chip, so every line fits on screen for comparison. Chips
 * sit in shared columns across the board; the button's label keeps the whole row for screen
 * readers.
 */
function CorridorStopEventChip({
  stopEvent,
  notes,
  stopId,
  partId,
  lineSelection,
  isLead,
  isSelected,
  isPinned,
  feedNow,
  countdownOptions,
}: {
  stopEvent: StopEvent;
  /** What the heading cannot say for this journey. */
  notes: CorridorStopEventNotes;
  stopId: string;
  /** The part the board is read at, kept by a tap. */
  partId: string | undefined;
  /** The lines read together, so a chip tapped in a bundle stays in it. */
  lineSelection: LineSelection | undefined;
  /** The next journey this way. */
  isLead: boolean;
  isSelected: boolean;
  isPinned: boolean;
  feedNow: number;
  countdownOptions: CountdownOptions;
}) {
  const timeReading = getDepartureTimeReading(stopEvent);
  return (
    <button
      type="button"
      className={classNames(
        "corridor-departure",
        isLead && "lead",
        isSelected && "selected",
        isPinned && "pinned",
        stopEvent.status === "cancelled" && "cancelled",
      )}
      aria-current={isSelected ? "true" : undefined}
      onClick={() =>
        navigateTo(getStopEventOpenPath(stopEvent, stopId, isPinned, lineSelection, partId))
      }
      aria-label={`${getStopEventAccessibilityLabel(stopEvent, feedNow, countdownOptions)}, ${
        isPinned ? "Auswahl aufheben" : "Fahrtverlauf öffnen"
      }`}
    >
      <span className="corridor-departure-countdown">
        <DepartureCountdown reading={getCountdownReading(stopEvent, feedNow, countdownOptions)} />
      </span>
      {/* Spoken in full in the button's label. */}
      {timeReading && (
        <small className="corridor-departure-time" aria-hidden="true">
          <DepartureTime reading={timeReading} />
        </small>
      )}
      {notes.notes.map((note) => (
        <small key={note} className="corridor-departure-note">
          {note}
        </small>
      ))}
      {notes.warnings.map((warning) => (
        <small key={warning} className="corridor-departure-note corridor-departure-warning">
          {warning}
        </small>
      ))}
    </button>
  );
}

/** The direction as heard: line, ends, where to stand, shared warnings. */
function getCorridorSpokenLabel(
  corridor: StopServiceCorridor,
  lineId: string,
  { spokenBoardingText, notes, warnings }: CorridorCaption,
): string {
  // The way's places are visual only; the label speaks the direction and ends.
  const termini = getCorridorTermini(corridor.places);
  const directionIndex = termini.findIndex(({ label }) => label === corridor.directionLabel);
  const onwardPlaces = (directionIndex >= 0 ? termini.slice(directionIndex + 1) : [])
    .map((place) => `, weiter bis ${place.label}`)
    .join("");
  const boarding = spokenBoardingText ? `, ab ${spokenBoardingText}` : "";
  const shared = [...notes, ...warnings].map((statement) => `, ${statement}`).join("");
  return `Linie ${lineId} Richtung ${corridor.directionLabel}${onwardPlaces}${boarding}${shared}`;
}

/** The way's places stand down until the direction fits one line. */
const DIRECTION_LINE_BUDGET = 1;

/**
 * How many of the way's places to drop so the direction fits one line, measured on a hidden copy:
 * the least prominent goes first until it fits. A new corridor starts with every place again. The
 * ends never drop; they wrap.
 */
function useWayPlacesFit(
  corridor: StopServiceCorridor,
  wayPlaceCount: number,
): {
  headingRef: React.RefObject<HTMLHeadingElement | null>;
  measureRef: React.RefObject<HTMLSpanElement | null>;
  standDownCount: number;
} {
  const headingRef = useRef<HTMLHeadingElement>(null);
  const measureRef = useRef<HTMLSpanElement>(null);
  const corridorRef = useRef(corridor);
  const [standDownCount, setStandDownCount] = useState(0);

  useLayoutEffect(() => {
    // A stand-down re-runs this effect; a new corridor resets it.
    const isFreshCorridor = corridorRef.current !== corridor;
    corridorRef.current = corridor;
    if (isFreshCorridor && standDownCount > 0) {
      setStandDownCount(0);
      return;
    }

    const measure = () => {
      const measureElement = measureRef.current;
      if (!measureElement || standDownCount >= wayPlaceCount) return;
      const lineHeight = Number.parseFloat(getComputedStyle(measureElement).lineHeight);
      if (!Number.isFinite(lineHeight)) return;
      if (measureElement.getBoundingClientRect().height <= lineHeight * DIRECTION_LINE_BUDGET + 0.5)
        return;
      setStandDownCount(standDownCount + 1);
    };
    measure();
    if (typeof ResizeObserver === "undefined" || !headingRef.current) return;
    const observer = new ResizeObserver(measure);
    observer.observe(headingRef.current);
    return () => observer.disconnect();
  }, [corridor, standDownCount, wayPlaceCount]);

  return { headingRef, measureRef, standDownCount };
}

/** The way as drawn: places joined by arrows, ends always, places between only where they fit. */
function DirectionChain({
  places,
  directionLabel,
  standDownCount,
}: {
  places: readonly StopServiceCorridorPlace[];
  directionLabel: string;
  standDownCount: number;
}) {
  const shown = getShownCorridorPlaces(places, standDownCount);
  if (shown.length === 0) {
    // No way observed: the direction is the name.
    return <span>{directionLabel}</span>;
  }
  const directionIndex = shown.findIndex(
    ({ isTerminus, label }) => isTerminus && label === directionLabel,
  );
  return (
    <>
      {shown.map((place, index) => (
        <span
          key={index}
          className={index === directionIndex ? undefined : "departure-board-corridor-onward"}
        >
          {index > 0 && <b aria-hidden="true">→</b>}
          {place.label}
        </span>
      ))}
    </>
  );
}

/**
 * One direction of one line: the corridor's name and fixed countdown columns, so neither squeezes
 * the other.
 */
function CorridorGroup({
  corridor,
  lineId,
  parts,
  renderChip,
}: {
  corridor: StopServiceCorridor;
  lineId: string;
  parts: readonly StopPlacePart[];
  renderChip: (stopEvent: StopEvent, notes: CorridorStopEventNotes, isLead: boolean) => ReactNode;
}) {
  const termini = getCorridorTermini(corridor.places);
  const wayPlaceCount = corridor.places.length - termini.length;
  const { headingRef, measureRef, standDownCount } = useWayPlacesFit(corridor, wayPlaceCount);
  const shownStopEvents = corridor.stopEvents.slice(0, CORRIDOR_COLUMN_COUNT);
  // Read from the journeys shown, so the caption never speaks for one the rider cannot see.
  const caption = getCorridorCaption(shownStopEvents, parts);
  // The shared route is claimed only where observed in full.
  const sharesLinienweg =
    corridor.hasObservedSharedRoute && termini.length <= 1 && corridor.destinations.length > 1;

  return (
    <section
      className="departure-board-corridor"
      aria-label={getCorridorSpokenLabel(corridor, lineId, caption)}
    >
      <h3 ref={headingRef}>
        {/* Places stand down in rank order to fit one line; ends never clip, they wrap. */}
        <span className="departure-board-corridor-direction">
          <DirectionChain
            places={corridor.places}
            directionLabel={corridor.directionLabel}
            standDownCount={standDownCount}
          />
        </span>
        {wayPlaceCount > 0 && (
          <span
            ref={measureRef}
            className="departure-board-corridor-direction departure-board-corridor-direction-measure"
            aria-hidden="true"
          >
            <DirectionChain
              places={corridor.places}
              directionLabel={corridor.directionLabel}
              standDownCount={standDownCount}
            />
          </span>
        )}
        {(caption.boardingText ||
          sharesLinienweg ||
          caption.notes.length > 0 ||
          caption.warnings.length > 0) && (
          <span className="departure-board-corridor-captions">
            {/* Spoken in the section's label. */}
            {caption.boardingText && <small aria-hidden="true">{caption.boardingText}</small>}
            {/* Only journeys that part are labelled. */}
            {sharesLinienweg && <small>gemeinsamer Linienweg</small>}
            {caption.notes.map((note) => (
              <small key={note} aria-hidden="true">
                {note}
              </small>
            ))}
            {caption.warnings.map((warning) => (
              <small key={warning} className="departure-board-corridor-warning" aria-hidden="true">
                {warning}
              </small>
            ))}
          </span>
        )}
      </h3>
      <div className="departure-board-corridor-strip">
        {shownStopEvents.map((stopEvent, index) =>
          renderChip(
            stopEvent,
            getCorridorStopEventNotes(stopEvent, corridor, caption),
            index === 0,
          ),
        )}
        {/* Empty cells keep the board's columns aligned. */}
        {Array.from({ length: CORRIDOR_COLUMN_COUNT - shownStopEvents.length }, (_, index) => (
          <i key={`blank-${index}`} className="corridor-departure-blank" aria-hidden="true" />
        ))}
      </div>
    </section>
  );
}

/** One line's departures by direction, beside its badge, which opens the line. */
function LineGroup({
  group,
  stopId,
  partId,
  parts,
  renderChip,
}: {
  group: StopServiceCorridorLineGroup;
  stopId: string;
  partId: string | undefined;
  parts: readonly StopPlacePart[];
  renderChip: (stopEvent: StopEvent, notes: CorridorStopEventNotes, isLead: boolean) => ReactNode;
}) {
  // The arrow's line colour, as text.
  const badgeStyle = { "--line-tone": group.line.textTone } as CSSProperties;
  return (
    <section className="departure-board-line-group" aria-label={`Linie ${group.line.id}`}>
      <h2>
        <button
          type="button"
          className="stop-line-group-heading"
          onClick={() =>
            navigateTo(routePaths.line(group.line.id, stopId, [], partId, group.line.identity))
          }
          aria-label={`Linie ${group.line.id}, Linienverlauf öffnen`}
          title="Linienverlauf öffnen"
          style={badgeStyle}
        >
          <LineBadge line={group.line} size="sm" />
          <b aria-hidden="true">›</b>
        </button>
      </h2>
      <div className="departure-board-line-corridors">
        {group.corridors.map((corridor) => (
          <CorridorGroup
            key={corridor.id}
            corridor={corridor}
            lineId={group.line.id}
            parts={parts}
            renderChip={renderChip}
          />
        ))}
      </div>
    </section>
  );
}

/**
 * The board's line order: departures by line and direction. Groups come prebuilt from
 * `getStopServiceCorridorLineGroups`.
 */
export function StopEventBoardLineOrder({
  groups,
  stopId,
  partId,
  parts,
  lineSelection,
  selectedStopEvent,
  feedNow,
}: {
  groups: readonly StopServiceCorridorLineGroup[];
  stopId: string;
  /** The part the board is read at, kept by a tap. */
  partId?: string;
  /** The stop place's parts, so each direction can say which it leaves from. */
  parts: readonly StopPlacePart[];
  /** The lines in view; their journeys read as selected. */
  lineSelection: LineSelection | undefined;
  /** The pinned journey, selected on every row of that vehicle. */
  selectedStopEvent: StopEvent | undefined;
  feedNow: number;
}) {
  const { isShowingLastMinuteSeconds } = useStoredPreference(appSettings);
  const countdownOptions = { isShowingLastMinuteSeconds };
  const renderChip = (stopEvent: StopEvent, notes: CorridorStopEventNotes, isLead: boolean) => (
    <CorridorStopEventChip
      key={stopEvent.id}
      stopEvent={stopEvent}
      notes={notes}
      stopId={stopId}
      partId={partId}
      lineSelection={lineSelection}
      isLead={isLead}
      isSelected={isStopEventSelected(stopEvent, selectedStopEvent, lineSelection)}
      isPinned={isStopEventPinned(stopEvent, selectedStopEvent)}
      feedNow={feedNow}
      countdownOptions={countdownOptions}
    />
  );

  return (
    <div className="departure-board-line-order">
      {groups.map((group) => (
        <LineGroup
          key={group.id}
          group={group}
          stopId={stopId}
          partId={partId}
          parts={parts}
          renderChip={renderChip}
        />
      ))}
    </div>
  );
}
