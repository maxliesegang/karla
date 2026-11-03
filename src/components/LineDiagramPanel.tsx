import { useMemo, useRef } from "react";
import type {
  StopEvent,
  StopEventBoard,
  TransitLine,
  TransitNetwork,
  StopPlace,
  Call,
} from "../data/transit-types";
import { getStopEventAddressId, getSelectionPath, navigateTo, routePaths } from "../routing";
import { useTransientScrollbar } from "../hooks/scrollbar";
import { usePullToRefresh } from "../hooks/pull-to-refresh";
import { useMarkPresence } from "../hooks/mark-presence";
import { LINE_OBSERVATION_REFRESH_MS } from "../hooks/stop-event-board-collection";
import { getLineRefreshLabel, PullToRefreshStrip } from "./PullToRefreshStrip";
import { classNames } from "../lib/class-names";
import {
  getLineBundleBranchKey,
  getLineBundleTermini,
  type LineBundleBranch,
  type LineBundleOffer,
} from "../lib/line-bundles";
import { isCurrentLineDiagramStop } from "../lib/line-diagram";
import { needsLineOutline } from "../lib/line-sign-colors";
import { LineDiagramStopRow } from "./line-diagram/LineDiagramStopRow";
import { LineDiagramVehicleLayer } from "./line-diagram/LineDiagramVehicleLayer";
import { LineDiagramBranch } from "./line-diagram/LineDiagramBranch";
import { LineDiagramBundleControls } from "./line-diagram/LineDiagramBundleControls";
import { LineDiagramLineSigns } from "./line-diagram/LineDiagramLineSigns";
import { EMPTY_LINE_BUNDLE_BRANCH_VEHICLES } from "./line-diagram/bundle";
import {
  useCurrentStopMove,
  useStopPlacement,
  useDatedJourneyPositionScroll,
  useVehicleLayerGeometry,
} from "./line-diagram/layout";
import { useLineDiagramReading } from "./line-diagram/reading";
import { FEED_UNREADABLE_TEXT } from "./feed-copy";

type LineDiagramPanelProps = {
  line: TransitLine;
  /** Siblings read with it, drawn only over the stretch all were observed running together. */
  bundledLines?: readonly TransitLine[];
  /** Siblings this stop's corridor could be read with. */
  bundleOffers?: readonly LineBundleOffer[];
  /** Adding or dropping a sibling; navigates, since the bundle is part of the address. */
  onChangeBundle?: (bundledLineIds: readonly string[]) => void;
  network: TransitNetwork;
  /** The stop this line was selected at, which this view steps back up to. */
  stop: StopPlace;
  stopEvent?: StopEvent;
  /**
   * The addressed journey; unlike `departure` it does not blink during re-reads, so placement keys
   * on it.
   */
  addressId?: string;
  /** Where the rider was last heading on this line, so the diagram keeps its direction. */
  preferredDestination?: string;
  stopEventBoard: StopEventBoard | null;
  /** The stop's board plus samples along the line. */
  lineStopEventBoards: readonly StopEventBoard[];
  /**
   * The Zentrum observation boards, whose journeys describe the lines met further out (for
   * changes).
   */
  observationBoards: readonly StopEventBoard[];
  /** A ride: the diagram alone at full width, with room to state changes at every stop. */
  isRide: boolean;
  /** The ride's Einstieg, named on its row. */
  originStopId?: string;
  /** The rider's Ausstieg, drawn as the end of the ride still ahead. */
  alightingStopId?: string;
  /** Marking an Ausstieg: on a ride, a row tap toggles it. */
  onToggleAlighting?: (stopId: string) => void;
  /** Bumped when the rider asks to see the journey on the line. */
  datedJourneyPositionRequest?: number;
  /**
   * The stop the ride runs towards, as the ride card reads it (possibly from the rider's position),
   * so the position control scrolls to the stop the card names.
   */
  rideNextCall?: Call;
  /** Stacked, the page owns the pull. */
  isStacked?: boolean;
  /**
   * Reads the dated journeys in view again (pull down past the first stop); settles the pull when
   * done.
   */
  onRefresh?: () => Promise<unknown>;
};

export function LineDiagramPanel({
  line,
  bundledLines,
  bundleOffers,
  onChangeBundle,
  network,
  stop,
  stopEvent: observedStopEvent,
  addressId,
  preferredDestination,
  stopEventBoard,
  lineStopEventBoards,
  observationBoards,
  isRide,
  originStopId,
  alightingStopId,
  onToggleAlighting,
  datedJourneyPositionRequest = 0,
  rideNextCall,
  isStacked = false,
  onRefresh,
}: LineDiagramPanelProps) {
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const pullStripRef = useRef<HTMLDivElement>(null);
  usePullToRefresh({
    listRef: scrollContainerRef,
    indicatorRef: pullStripRef,
    onRefresh: onRefresh ?? (() => {}),
    isEnabled: !isStacked && Boolean(onRefresh),
  });
  const stopListRef = useRef<HTMLDivElement>(null);
  // What is drawn; everything below is where it goes.
  const {
    stopEvent,
    fork,
    branches,
    lineById,
    bundleControls,
    diagramStops,
    diagramStopNames,
    isPinnedDatedJourneyReading,
    currentStopIndex,
    vehicleCoordinateKey,
    vehicles,
    vehicleLabelByRowIndex,
    vehiclesByBranchKey,
    transferKeysByBranchKey,
    totalVehicleCount,
    datedJourneyPositionStopIndex,
    rowFeedNow,
    statusLabel,
    datedJourneyPositionHint,
    termini,
  } = useLineDiagramReading({
    line,
    bundledLines,
    bundleOffers,
    network,
    stop,
    stopEvent: observedStopEvent,
    preferredDestination,
    stopEventBoard,
    lineStopEventBoards,
    observationBoards,
    isRide,
    rideNextCall,
  });
  const { branchesAhead, branchesBehind, junctionAhead, junctionBehind, hasFork } = fork;
  // Two observation rounds, so a journey one refresh misses does not enter again.
  const markPresence = useMarkPresence(line.id, 2 * LINE_OBSERVATION_REFRESH_MS);
  const displayedLines = [line, ...(bundledLines ?? [])];
  const aheadTermini = getLineBundleTermini(branches, "ahead", termini.firstTerminus);
  const behindTermini = getLineBundleTermini(branches, "behind", termini.lastTerminus);
  const hasHeadingTermini = aheadTermini.length > 0 && behindTermini.length > 0;
  // One arrow per end: which end is on top is all the heading adds to the names.
  const renderHeadingEnd = (arrow: "↑" | "↓", names: readonly string[]) => (
    <span
      className="line-diagram-heading-end"
      role="group"
      aria-label={`${arrow === "↑" ? "Oben" : "Unten"} Richtung ${names.join(" oder ")}`}
    >
      <i aria-hidden="true">{arrow}</i>
      <span
        className={classNames("line-diagram-termini", names.length > 1 && "branched")}
        aria-hidden="true"
      >
        {names.map((name) => (
          <span key={name}>{name}</span>
        ))}
      </span>
    </span>
  );
  // On a ride a row tap sets the Ausstieg; elsewhere it moves the reading to that stop, keeping the
  // line and any pinned journey.
  const onActivate = useMemo(
    () =>
      onToggleAlighting && isRide
        ? { kind: "mark" as const, run: onToggleAlighting }
        : {
            kind: "open" as const,
            run: (stopId: string) =>
              navigateTo(
                getSelectionPath({
                  stopId,
                  lineId: line.id,
                  lineIdentity: line.identity,
                  bundledLineIds: (bundledLines ?? []).map(({ id }) => id),
                  addressId: stopEvent && getStopEventAddressId(stopEvent),
                }),
              ),
          },
    [bundledLines, stopEvent, isRide, line.id, line.identity, onToggleAlighting],
  );
  // One leg; past the junction its vehicles are this line's alone.
  const renderBranch = (branch: LineBundleBranch, index: number) => {
    const branchLine = lineById.get(branch.lineId);
    if (!branchLine) return null;
    return (
      <LineDiagramBranch
        key={getLineBundleBranchKey(branch)}
        branch={branch}
        line={branchLine}
        network={network}
        lineById={lineById}
        vehicles={
          vehiclesByBranchKey.get(getLineBundleBranchKey(branch)) ??
          EMPTY_LINE_BUNDLE_BRANCH_VEHICLES
        }
        selectedStopEvent={stopEvent}
        junctionStopName={branch.direction === "ahead" ? junctionAhead : junctionBehind}
        /* The first leg continues the trunk's rail; others join the junction by a horizontal this
           far. */
        connectorOffset={index}
        branchTransferKeys={
          index > 0 ? transferKeysByBranchKey.get(getLineBundleBranchKey(branch)) : undefined
        }
        rowFeedNow={rowFeedNow}
        presence={markPresence}
        /* Past the junction, the leg's stops open on its own line; the pinned journey only if it is
           that line's. */
        onOpenStop={(stopId) =>
          navigateTo(
            getSelectionPath({
              stopId,
              lineId: branch.lineId,
              lineIdentity: branchLine.identity,
              addressId:
                stopEvent && stopEvent.lineId === branch.lineId
                  ? getStopEventAddressId(stopEvent)
                  : undefined,
            }),
          )
        }
      />
    );
  };
  const vehicleLayerGeometry = useVehicleLayerGeometry({
    stopListRef,
    coordinateKey: vehicleCoordinateKey,
  });
  // Placement: see `useStopPlacement`. A ride moves only through the position control.
  useStopPlacement({
    placementKey: isRide ? null : (addressId ?? line.id),
    chainKey: vehicleCoordinateKey,
    containerRef: scrollContainerRef,
  });
  // Which way the rider's stop moved, so its note arrives from that side.
  const currentStopMove = useCurrentStopMove(currentStopIndex, vehicleCoordinateKey);
  useDatedJourneyPositionScroll(
    isRide ? `${addressId}#${datedJourneyPositionRequest}` : undefined,
    scrollContainerRef,
  );
  useTransientScrollbar(scrollContainerRef);

  return (
    <div
      className={classNames(
        "line-diagram",
        isRide && "ride",
        stopEvent && "has-selected-journey",
        /* A fork's legs stand side by side, so the diagram takes a wider column while there is
           one. */
        hasFork && "has-fork",
      )}
      style={
        {
          "--line-color": line.signColor,
          "--line-text": line.signInk,
          "--line-tone": line.textTone,
          "--line-edge": needsLineOutline(line.signColor) ? "var(--ink-soft)" : undefined,
        } as React.CSSProperties
      }
    >
      <div className="line-diagram-header">
        {/* On a ride the status card is the heading; else the sign leads to the line. */}
        {!isRide && (
          <>
            <LineDiagramLineSigns
              lines={displayedLines}
              onClearDatedJourney={
                stopEvent
                  ? () =>
                      navigateTo(
                        routePaths.line(
                          line.id,
                          stop.id,
                          (bundledLines ?? []).map(({ id }) => id),
                          undefined,
                          line.identity,
                        ),
                      )
                  : undefined
              }
              clearDatedJourneyLabel={
                stopEvent
                  ? `Fahrt Richtung ${stopEvent.destinationText} nicht mehr hervorheben, Linien ${displayedLines
                      .map(({ id }) => id)
                      .join(", ")} zeigen`
                  : undefined
              }
            />
            <h1>
              {stopEvent ? (
                renderHeadingEnd("↑", [stopEvent.destinationText])
              ) : hasHeadingTermini ? (
                <>
                  {renderHeadingEnd("↑", aheadTermini)}
                  {renderHeadingEnd("↓", behindTermini)}
                </>
              ) : (
                line.name
              )}
            </h1>
          </>
        )}
        <div className="line-diagram-header-actions">
          {!isRide && onChangeBundle && (
            <LineDiagramBundleControls
              controls={bundleControls}
              lineById={lineById}
              fallbackLine={line}
              onChangeBundle={onChangeBundle}
            />
          )}
          {totalVehicleCount > 0 && (
            <details className="line-diagram-legend line-diagram-legend-compact">
              <summary
                aria-label={`${totalVehicleCount} Fahrzeug${totalVehicleCount === 1 ? "" : "e"}, Positionen geschätzt`}
              >
                <i aria-hidden="true" />
                <span aria-hidden="true">{totalVehicleCount}</span>
              </summary>
              <span className="line-diagram-legend-tooltip">
                Positionen aus den laufenden Fahrten geschätzt · gestrichelt: ohne Echtzeit, nach
                Fahrplan
              </span>
            </details>
          )}
          {/* The way into the ride; the step-up control is the way out. */}
          {stopEvent && !isRide && (
            <button
              type="button"
              className="line-diagram-ride-toggle"
              onClick={() => navigateTo(routePaths.ride(getStopEventAddressId(stopEvent), stop.id))}
            >
              <i aria-hidden="true" />
              Fahrt begleiten
            </button>
          )}
          {statusLabel && <span className="chip">{statusLabel}</span>}
        </div>
      </div>

      {/* The pinned journey's missing mark, explained in words. */}
      {datedJourneyPositionHint && (
        <p className="line-diagram-journey-hint" role="status">
          {datedJourneyPositionHint}
        </p>
      )}

      {!isStacked && (
        <PullToRefreshStrip stripRef={pullStripRef} busyLabel={getLineRefreshLabel(isRide)} />
      )}
      <div ref={scrollContainerRef} className="line-diagram-stops">
        {/* The fork at the end the line runs towards: one leg per line past the junction. */}
        {fork.terminatingAhead && (
          <p className="line-diagram-split ahead" role="status">
            {fork.terminatingAhead}
          </p>
        )}
        {branchesAhead.length > 0 && (
          <div
            className="line-diagram-fork ahead"
            /* An opened answer on a leg may take this fraction of the panel. */
            style={{ "--line-diagram-fork-legs": branchesAhead.length } as React.CSSProperties}
          >
            {branchesAhead.map(renderBranch)}
          </div>
        )}
        <div
          ref={stopListRef}
          className="line-diagram-stop-list"
          data-current-stop-move={currentStopMove}
        >
          {diagramStops.map((diagramStop, index) => (
            <LineDiagramStopRow
              key={`${diagramStop.stopName}-${index}`}
              diagramStop={diagramStop}
              index={index}
              isCurrent={isCurrentLineDiagramStop(diagramStops, currentStopIndex, index)}
              vehicleLabel={vehicleLabelByRowIndex.get(index) ?? ""}
              isFirst={index === 0 && branchesAhead.length === 0}
              isLast={index === diagramStops.length - 1 && branchesBehind.length === 0}
              isSelectedStopEvent={Boolean(stopEvent)}
              isOrigin={Boolean(originStopId) && diagramStop.stopId === originStopId}
              isAlighting={Boolean(alightingStopId) && diagramStop.stopId === alightingStopId}
              isDatedJourneyPositionAnchor={index === datedJourneyPositionStopIndex}
              onActivate={onActivate}
              feedNow={rowFeedNow}
            />
          ))}
          <LineDiagramVehicleLayer
            key={vehicleCoordinateKey}
            vehicles={vehicles}
            lineById={lineById}
            stopNames={diagramStopNames}
            geometry={vehicleLayerGeometry}
            presence={markPresence}
          />
        </div>
        {/* The other end, for a stop the lines part at both ways. */}
        {branchesBehind.length > 0 && (
          <div
            className="line-diagram-fork behind"
            /* An opened answer on a leg may take this fraction of the panel. */
            style={{ "--line-diagram-fork-legs": branchesBehind.length } as React.CSSProperties}
          >
            {branchesBehind.map(renderBranch)}
          </div>
        )}
        {fork.terminatingBehind && (
          <p className="line-diagram-split behind">{fork.terminatingBehind}</p>
        )}
        {diagramStops.length === 0 &&
          // A journey whose read is still out is loading, not unavailable.
          (stopEventBoard === null || isPinnedDatedJourneyReading ? (
            <div className="panel-empty">
              <strong>Fahrtverlauf wird geladen …</strong>
            </div>
          ) : (
            <div className="panel-empty">
              <strong>Fahrtverlauf nicht verfügbar</strong>
              {stopEventBoard.dataStatus === "unavailable" && (
                <span>{stopEventBoard.errorMessage ?? FEED_UNREADABLE_TEXT}</span>
              )}
            </div>
          ))}
      </div>
    </div>
  );
}
