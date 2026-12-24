import type { StopEvent, TransitLine, Call } from "../data/transit-types";
import { createStopEventLineSign } from "../data/line-signs";
import { compareLines, isNetworkLineIdentity } from "./network-lines";
import { getLineIdentity, isRowOfLine } from "./line-identity";
import { getLineSelectionIds, getSelectedLineIdentity, type LineSelection } from "./line-bundles";
import { findStopCorridorPattern, type StopCorridorPatterns } from "./stop-corridor-patterns";
import {
  getCallDirectionLabel,
  getCorridorTermini,
  getCorridorWayPlaces,
  type PlaceLineFamilies,
  type StopServiceCorridorPlace,
} from "./stop-corridor-way";
import { network } from "../networks/network";
import { compareGermanNames } from "./text";
import {
  findFirstCallBeyondStop,
  getCallKey,
  getCommonCallPrefix,
  getVisitedStopKeys,
} from "./calls";

/** Journeys that leave the current stop over the same first timetabled link. */
export type StopServiceCorridor = {
  id: string;
  /**
   * The place the corridor heads into (municipality or Karlsruhe district shared farthest ahead);
   * the headsign where nothing was observed or the place is the rider's own.
   */
  directionLabel: string;
  /**
   * The places along the way in route order: every end, then prominent places between, up to three
   * in all. The places between are enrichment, shown where there is width.
   */
  places: StopServiceCorridorPlace[];
  /** The journeys' headsigns, in board order. */
  destinations: string[];
  /**
   * By row id, where a journey ends when the heading does not say so: `nur bis …` for a short
   * working, else its headsign. Journeys to the heading's farthest end have none.
   */
  destinationNoteById: ReadonlyMap<string, string>;
  stopEvents: StopEvent[];
  hasObservedTopology: boolean;
  /**
   * Whether every journey matched a full observed route and those routes run together; a shared
   * first link alone does not show they stay together.
   */
  hasObservedSharedRoute: boolean;
};

export type StopServiceCorridorLineGroup = {
  id: string;
  line: TransitLine;
  corridors: StopServiceCorridor[];
};

/** What a corridor's journeys were observed doing, before it is named. */
type StopCorridorDraft = {
  stopEvents: StopEvent[];
  sequences: (readonly Call[])[];
  /** Each fully matched journey's route, by row id. */
  routeById: Map<string, readonly Call[]>;
  /** The call every journey leaves this stop by: the corridor's identity. */
  firstCall: Call | undefined;
  /** Journeys matched over their full remaining route. */
  fullRoutes: number;
  hasObservedTopology: boolean;
};

/**
 * A corridor with the stop its journeys part at, which distinguishes a line's corridors where the
 * place names collide. Undefined where nothing was observed.
 */
type NamedStopCorridor = StopServiceCorridor & { partingLabel: string | undefined };

type CorridorNamingKnowledge = {
  boardPlaceName: string | undefined;
  lineFamiliesByPlace: PlaceLineFamilies;
  lineFamilyId: string;
};

const VIA_PATTERN = /\s+(?:über|ü\.)\s.*$/;

/** Where the headsign says the journey ends, without the home municipality and the way there. */
const getHeadsign = ({ destinationText }: StopEvent): string =>
  destinationText.replace(network.home.stopNamePrefix, "").replace(VIA_PATTERN, "");

/** The notes for a corridor whose heading states `places`, or only `directionLabel` without them. */
function getDestinationNotes(
  { stopEvents, routeById }: Pick<StopCorridorDraft, "stopEvents" | "routeById">,
  directionLabel: string,
  places: readonly StopServiceCorridorPlace[],
): Map<string, string> {
  const farthestLabel = getCorridorTermini(places).at(-1)?.label ?? directionLabel;
  // With places, every known route is a prefix of the longest, so its length says how far it runs.
  const lengthById = new Map(
    places.length > 0
      ? [...routeById].map(([id, route]) => [id, getVisitedStopKeys(route).length] as const)
      : [],
  );
  const farthestLength = Math.max(0, ...lengthById.values());

  const notes = new Map<string, string>();
  for (const stopEvent of stopEvents) {
    const { id } = stopEvent;
    const headsign = getHeadsign(stopEvent);
    const length = lengthById.get(id);
    if (length === farthestLength) continue;
    if (length !== undefined) notes.set(id, `nur bis ${headsign}`);
    else if (headsign !== farthestLabel) notes.set(id, headsign);
  }
  return notes;
}

function nameStopCorridor(
  id: string,
  draft: StopCorridorDraft,
  knowledge: CorridorNamingKnowledge,
): NamedStopCorridor {
  const { boardPlaceName } = knowledge;
  const destinations = [
    ...new Set(draft.stopEvents.map(({ destinationText: destination }) => destination)),
  ];
  const sharedCall = getCommonCallPrefix(draft.sequences).at(-1);
  const headsignByRoute = new Map(
    draft.stopEvents.flatMap((stopEvent) => {
      const route = draft.routeById.get(stopEvent.id);
      return route ? [[route, getHeadsign(stopEvent)] as const] : [];
    }),
  );
  const places = getCorridorWayPlaces(draft.sequences, { ...knowledge, headsignByRoute });
  // The nearest end names the direction.
  const nearestPlace = getCorridorTermini(places)[0]?.label;
  const directionLabel =
    nearestPlace ??
    (sharedCall
      ? getCallDirectionLabel(sharedCall, boardPlaceName)
      : getHeadsign(draft.stopEvents[0]));

  return {
    id,
    directionLabel,
    places,
    destinationNoteById: getDestinationNotes(draft, directionLabel, places),
    partingLabel: draft.firstCall?.stopName || undefined,
    destinations,
    stopEvents: draft.stopEvents,
    hasObservedTopology: draft.hasObservedTopology,
    hasObservedSharedRoute:
      draft.fullRoutes === draft.stopEvents.length && nearestPlace !== undefined,
  };
}

/**
 * Where two corridors of a line name the same place, they fall back to the stop they part at, which
 * is unique per corridor. A row with nothing observed keeps its headsign.
 */
function resolveCollidingLabels(corridors: readonly NamedStopCorridor[]): StopServiceCorridor[] {
  // Only the ends count toward a collision; the places between may be dropped.
  const getLabelKey = ({ directionLabel, places }: StopServiceCorridor) =>
    [
      directionLabel,
      ...getCorridorTermini(places)
        .slice(1)
        .map(({ label }) => label),
    ].join(">");

  // Computed once per corridor; the key walks the whole way.
  const labelKeys = corridors.map(getLabelKey);
  const countByLabel = new Map<string, number>();
  for (const key of labelKeys) countByLabel.set(key, (countByLabel.get(key) ?? 0) + 1);

  return corridors.map(({ partingLabel, ...corridor }, index) => {
    if (countByLabel.get(labelKeys[index]) === 1) return corridor;
    const directionLabel = partingLabel ?? corridor.directionLabel;
    return {
      ...corridor,
      directionLabel,
      places: [],
      // The heading no longer names an end, so every journey states its own.
      destinationNoteById: getDestinationNotes(
        { stopEvents: corridor.stopEvents, routeById: new Map() },
        directionLabel,
        [],
      ),
    };
  });
}

/**
 * The line order's groups: journeys by outgoing corridor rather than terminus, so a short working
 * and a through service sharing a first link group together. A journey's own route is preferred,
 * else its line's predominant route to that headsign (`StopCorridorPatterns`); unknown or contested
 * journeys group by headsign. Corridors are named by the place they head into; headsigns stay on
 * countdowns.
 */
export function getStopServiceCorridorLineGroups(
  stopEvents: readonly StopEvent[],
  patterns: StopCorridorPatterns,
): StopServiceCorridorLineGroup[] {
  const { boardPlaceName, lineFamiliesByPlace } = patterns;
  const groups = new Map<
    string,
    { line: TransitLine; corridors: Map<string, StopCorridorDraft> }
  >();

  for (const stopEvent of stopEvents) {
    const lineId = stopEvent.lineId;
    // Another operator's line of the network's line's name is its own group.
    const identity = getLineIdentity(stopEvent.lineRef);
    const groupId = isNetworkLineIdentity(identity) ? lineId : `${lineId}@${identity}`;
    const match = findStopCorridorPattern(patterns, stopEvent);
    const firstObservedStop = match
      ? findFirstCallBeyondStop(match.calls, patterns.stopId)
      : undefined;
    // An unknown route groups by headsign, so rows do not appear and vanish as journeys resolve.
    const corridorId = firstObservedStop
      ? `observed:${getCallKey(firstObservedStop)}`
      : `unknown:${stopEvent.destinationText}`;
    const group = groups.get(groupId) ?? {
      line: {
        ...createStopEventLineSign(stopEvent),
        id: lineId,
        name: lineId,
        destinations: [],
      },
      corridors: new Map(),
    };
    const corridor = group.corridors.get(corridorId) ?? {
      stopEvents: [],
      sequences: [],
      routeById: new Map(),
      firstCall: firstObservedStop,
      fullRoutes: 0,
      hasObservedTopology: Boolean(firstObservedStop),
    };
    corridor.stopEvents.push(stopEvent);
    // A round trip ends where it began, so its headsign names the direction.
    if (match?.hasFullRoute && match.calls.at(-1)?.stopPlaceId !== patterns.stopId) {
      corridor.sequences.push(match.calls);
      corridor.routeById.set(stopEvent.id, match.calls);
      corridor.fullRoutes += 1;
    }
    group.corridors.set(corridorId, corridor);
    groups.set(groupId, group);
  }

  return [...groups]
    .map(([id, group]) => {
      const named = [...group.corridors].map(([corridorId, draft]) =>
        nameStopCorridor(`${id}:${corridorId}`, draft, {
          boardPlaceName,
          lineFamiliesByPlace,
          lineFamilyId: group.line.id,
        }),
      );
      return {
        id,
        // The badge's ends, in board order.
        line: {
          ...group.line,
          destinations: [...new Set(named.flatMap(({ destinations }) => destinations))],
        },
        corridors: resolveCollidingLabels(named).sort((first, second) =>
          compareGermanNames(first.directionLabel, second.directionLabel),
        ),
      };
    })
    .sort((first, second) => compareLines(first.line, second.line));
}

/** The lines in view first, in the address's order; the rest keep theirs. */
export function withSelectedLinesFirst(
  groups: readonly StopServiceCorridorLineGroup[],
  selection: LineSelection | undefined,
): readonly StopServiceCorridorLineGroup[] {
  if (!selection) return groups;
  const selected = getLineSelectionIds(selection).flatMap((lineId) =>
    groups.filter(({ corridors }) =>
      isRowOfLine(corridors[0].stopEvents[0], lineId, getSelectedLineIdentity(selection, lineId)),
    ),
  );
  return [...new Set([...selected, ...groups])];
}
