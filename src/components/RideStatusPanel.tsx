import { Fragment } from "react";
import type { StopEvent, TransitLine } from "../data/transit-types";
import type { RidePositionController } from "../hooks/ride-position";
import { useStopAnnouncements } from "../hooks/stop-announcements";
import {
  formatClockTime,
  getRideCountdownSourceLabel,
  getCallTimeReading,
} from "../lib/stop-event-presentation";
import type { RideProgress } from "../lib/ride-progress";
import { getStopAnnouncement } from "../lib/stop-announcements";
import { classNames } from "../lib/class-names";
import { formatStopCount } from "../lib/text";
import { LineBadge } from "./LineBadge";
import { getStopEventAddressId } from "../routing";

/** Lets a double name (`Karlstor/Bundesgerichtshof`) wrap at its slash. */
const withSlashBreaks = (stopName: string) =>
  stopName.split("/").map((part, index) => (
    <Fragment key={index}>
      {index > 0 && (
        <>
          /<wbr />
        </>
      )}
      {part}
    </Fragment>
  ));

/**
 * The ride card, always in view: the next stop as a countdown, and the Ausstieg with its stop
 * count. It says whether the countdown comes from the rider's position or the feed's estimate, and
 * once boards stop listing the journey, that it shows the last observation and when it was taken.
 * Each new next stop is announced: aloud where the rider turned it on, else to a screen reader.
 */
export function RideStatusPanel({
  line,
  stopEvent,
  rideProgress,
  feedNow,
  isRetainedObservation,
  observedAt,
  ridePosition,
  onClearAlighting,
  onShowPosition,
  onEndRide,
}: {
  line: TransitLine;
  stopEvent: StopEvent;
  rideProgress: RideProgress;
  feedNow: number;
  /** Boards no longer carry the journey; this is its last reading. */
  isRetainedObservation: boolean;
  observedAt: number;
  /** The device's position reading, and the way to grant it. */
  ridePosition: RidePositionController;
  onClearAlighting?: () => void;
  /** Shows the journey's position in the line diagram. */
  onShowPosition: () => void;
  onEndRide: () => void;
}) {
  const {
    isBoarding,
    approach,
    nextCall,
    minutesToNextCall,
    alightingCall,
    stopsToAlighting,
    isAlightingNext,
    isFinished,
    finalCall,
  } = rideProgress;
  const alightingCallTime = alightingCall && getCallTimeReading(alightingCall, feedNow);
  const nextCallTime = nextCall && getCallTimeReading(nextCall, feedNow);
  const countdownSourceLabel = getRideCountdownSourceLabel(rideProgress, nextCallTime);
  const announcement = getStopAnnouncement(stopEvent.calls ?? [], rideProgress, {
    lineName: line.id,
    destinationText: stopEvent.destinationText,
  });
  // The dated journey, not the board row, which changes as the ride is read from other stops.
  const announcements = useStopAnnouncements(getStopEventAddressId(stopEvent), announcement);

  if (isFinished) {
    return (
      <section className="ride-status ride-status-ended" aria-label="Fahrt beendet">
        <div className="ride-status-line">
          <LineBadge line={line} />
          <h1 className="ride-status-destination">Fahrt beendet</h1>
        </div>
        <p className="ride-status-primary">{finalCall?.stopName ?? stopEvent.destinationText}</p>
        <button type="button" className="ride-status-action" onClick={onEndRide}>
          Abfahrten hier
        </button>
      </section>
    );
  }

  return (
    <section
      className={classNames("ride-status", isAlightingNext && "ride-status-alighting-next")}
      aria-label={`Fahrt ${line.id} Richtung ${stopEvent.destinationText}`}
      /* Sticky on narrow screens: the diagram centres rows below it. */
      data-covers-page-top
    >
      {/* Only the stop changing is news; the minutes ticking are not. Silent while the voice speaks. */}
      <p className="ride-status-sr" aria-live="polite">
        {announcements.status === "on" ? "" : announcement?.text}
      </p>
      <div className="ride-status-line">
        <LineBadge line={line} />
        <h1 className="ride-status-destination">{stopEvent.destinationText}</h1>
        <button
          type="button"
          className="ride-status-end"
          onClick={onEndRide}
          aria-label="Fahrt beenden"
        >
          Beenden
        </button>
      </div>

      {/* Tapping the stop the ride runs towards finds the journey on the line. */}
      {nextCall && (
        <button type="button" className="ride-status-next" onClick={onShowPosition}>
          <small>
            {isBoarding
              ? "Einstieg"
              : isAlightingNext
                ? "Nächster Halt · dein Ausstieg"
                : "Nächster Halt"}
          </small>
          <span className="ride-status-primary">{nextCall.stopName}</span>
          <span className="ride-status-timing">
            {minutesToNextCall === undefined
              ? "ohne Zeitangabe"
              : minutesToNextCall <= 0
                ? "jetzt"
                : `in ${minutesToNextCall} min`}
            {/* The clock time the countdown lands on, and the struck schedule. */}
            {nextCallTime && (
              <>
                <span
                  className={classNames("ride-status-call-time", nextCallTime.punctuality)}
                  aria-hidden="true"
                >
                  {isBoarding ? "ab" : "an"} {nextCallTime.expectedTime}
                  {nextCallTime.timetabledTime && <s>{nextCallTime.timetabledTime}</s>}
                </span>
                <span className="ride-status-sr">{nextCallTime.accessibilityLabel}</span>
              </>
            )}
          </span>
          <span className="ride-status-source">{countdownSourceLabel}</span>
          <span className="ride-status-sr">, auf der Linie zeigen</span>
        </button>
      )}

      {/* Waiting: where the vehicle is, so the rider sees it coming. */}
      {approach && (
        <div className="ride-status-row">
          <span>
            <small>Nächster Halt</small>
            <strong>{withSlashBreaks(approach.call.stopName)}</strong>
          </span>
          <span className="ride-status-remaining">
            noch {formatStopCount(approach.stopsToBoarding)} bis Einstieg
          </span>
        </div>
      )}

      {alightingCall && !isAlightingNext && (
        <div className="ride-status-row">
          <span>
            <small>Ausstieg</small>
            <strong>{withSlashBreaks(alightingCall.stopName)}</strong>
          </span>
          <span className="ride-status-remaining">
            noch {formatStopCount(stopsToAlighting ?? 0)}
            {alightingCallTime && ` · ca. ${alightingCallTime.expectedTime}`}
          </span>
          {onClearAlighting && (
            <button
              type="button"
              onClick={onClearAlighting}
              aria-label={`Ausstieg ${alightingCall.stopName} aufheben`}
            >
              ×
            </button>
          )}
        </div>
      )}

      {/* The ride's two switches, and, until an Ausstieg is marked, how to mark one. */}
      <div className="ride-status-foot">
        {announcements.status !== "unsupported" && (
          <button
            type="button"
            className="ride-status-position"
            aria-pressed={announcements.status === "on"}
            onClick={announcements.toggle}
          >
            {announcements.status === "refused" ? "Ansagen fortsetzen" : "Ansagen"}
          </button>
        )}
        {ridePosition.canEnable && (
          <button type="button" className="ride-status-position" onClick={ridePosition.enable}>
            Standort nutzen
          </button>
        )}
        {!alightingCall && (
          <p className="ride-status-hint">Halt antippen, um den Ausstieg zu merken</p>
        )}
      </div>

      {/* The disclosure that the boards no longer list the journey. */}
      {/* Location denied or unanswered: the ride uses the feed's estimate and says so once. */}
      {ridePosition.message && (
        <p className="ride-status-note" role="status">
          {ridePosition.message}
        </p>
      )}

      {isRetainedObservation && (
        <p className="ride-status-retained" role="status">
          Letzte Beobachtung {formatClockTime(new Date(observedAt))}
        </p>
      )}
    </section>
  );
}
