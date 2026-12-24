/**
 * Made-up trams on the real Zentrum plan, to judge by eye: two whose predicted order turns round
 * mid-link, and some standing at stops, alone, facing each other and side by side. Dev server only: `npm run dev`, then /tests/demo/vehicle-exchange.html.
 */
import { useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { createZentrumLineSignReader } from "../../src/components/zentrum/line-sign";
import { ZentrumSchematic } from "../../src/components/zentrum/ZentrumSchematic";
import type { StopEvent, StopEventBoard } from "../../src/data/transit-types";
import { createZentrumSchematicReader } from "../../src/lib/zentrum-schematic";
import "../../src/index.css";
import { createStopEvent } from "../support/fixtures";
import liveJourneys from "../support/zentrum-live-dated-journeys-morning.json";

const ROUND_MS = 50_000;
/** When the prediction turns round, into a round. */
const REVISED_AT_MS = 15_000;
/** The link both trams are on: Kronenplatz to Marktplatz, in the tunnel. */
const LINK = ["de:08212:1002", "de:08212:1003"];
const LINE_IDS = ["1", "S5"];

type LiveJourney = {
  lineId: string;
  mode: string;
  calls: [stopPlaceId: string, stopPointId: string, bay: string, lat: number, lon: number][];
};
const journeys = liveJourneys as unknown as LiveJourney[];

const toCalls = ({ calls }: LiveJourney) =>
  calls.map(([stopPlaceId, stopPointId, bay]) => ({
    stopPlaceId,
    stopName: stopPlaceId,
    stopPointId,
    bay,
  }));

/** Untimed journeys only draw their lines. */
const lineEvidence: StopEvent[] = journeys.map((journey, index) =>
  createStopEvent({
    id: `evidence-${index}`,
    journeyRef: `evidence-${index}`,
    lineId: journey.lineId,
    ptMode: journey.mode as StopEvent["ptMode"],
    calls: toCalls(journey),
  }),
);

/** Leaves the link's first stop and reaches its second at these seconds of the round. */
type Times = { leaves: number; reaches: number };

function createTram(lineId: string, roundAt: number, { leaves, reaches }: Times): StopEvent {
  const linkIndex = (journey: LiveJourney) =>
    journey.calls.findIndex(
      ([, stopPointId], index) =>
        stopPointId === LINK[0] && journey.calls[index + 1]?.[1] === LINK[1],
    );
  const journey = journeys.find((live) => live.lineId === lineId && linkIndex(live) >= 0);
  if (!journey) throw new Error(`Line ${lineId} does not run over the link`);
  const first = linkIndex(journey);
  const calls = toCalls(journey).map((call, index) => {
    const second =
      index <= first ? leaves + (index - first) * 90 : reaches + (index - first - 1) * 90;
    const time = new Date(roundAt + second * 1_000).toISOString();
    return {
      ...call,
      timetabledArrivalTime: time,
      timetabledDepartureTime: time,
      estimatedArrivalTime: time,
      estimatedDepartureTime: time,
      delayMinutes: 0,
    };
  });
  return createStopEvent({
    id: `${lineId}-${roundAt}`,
    journeyRef: `${lineId}-${roundAt}`,
    lineId,
    ptMode: journey.mode as StopEvent["ptMode"],
    destinationText: "Nachgestellt",
    calls,
  });
}

/** Stands at a stop for the whole demo, riding its line as recorded or back again. */
function createStandingTram(
  lineId: string,
  stopPlaceId: string,
  startedAt: number,
  isReturning = false,
): StopEvent {
  const journey = journeys.find(
    (live) => live.lineId === lineId && live.calls.some(([place]) => place === stopPlaceId),
  );
  if (!journey) throw new Error(`Line ${lineId} does not call at ${stopPlaceId}`);
  const route = isReturning ? toCalls(journey).reverse() : toCalls(journey);
  const stand = route.findIndex((call) => call.stopPlaceId === stopPlaceId);
  const iso = (minute: number) => new Date(startedAt + minute * 60_000).toISOString();
  const id = `standing-${lineId}-${stopPlaceId}-${isReturning}`;
  return createStopEvent({
    id,
    journeyRef: id,
    lineId,
    ptMode: journey.mode as StopEvent["ptMode"],
    destinationText: "Nachgestellt",
    boardingStopPlaceId: stopPlaceId,
    timetabledDepartureTime: iso(60),
    calls: route.map((call, index) => ({
      ...call,
      timetabledArrivalTime: iso(index <= stand ? index - stand - 1 : index - stand + 60),
      timetabledDepartureTime: iso(index < stand ? index - stand - 1 : index - stand + 60),
      delayMinutes: 0,
    })),
  });
}

const createStandingTrams = (startedAt: number): StopEvent[] => [
  createStandingTram("3", "werderstrasse", startedAt),
  createStandingTram("1", "durlacher-tor", startedAt),
  createStandingTram("1", "durlacher-tor", startedAt, true),
  createStandingTram("S11", "augartenstrasse", startedAt),
  createStandingTram("S11", "augartenstrasse", startedAt, true),
  createStandingTram("S7", "kongresszentrum", startedAt),
  createStandingTram("S8", "kongresszentrum", startedAt, true),
];

const createBoard = (
  stopId: string,
  startedAt: number,
  stopEvents: readonly StopEvent[],
): StopEventBoard =>
  ({
    stopId,
    dataStatus: "live",
    feedUpdatedAt: new Date(startedAt).toISOString(),
    stopEvents: stopEvents.filter(({ boardingStopPlaceId }) => boardingStopPlaceId === stopId),
  }) as unknown as StopEventBoard;

function Demo() {
  const [selectedStopId, setSelectedStopId] = useState<string>();
  const [startedAt] = useState(() => Date.now());
  const [now, setNow] = useState(startedAt);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, []);
  const roundAt = startedAt + Math.floor((now - startedAt) / ROUND_MS) * ROUND_MS;
  const isRevised = now - roundAt >= REVISED_AT_MS;
  const trams = useMemo(
    () => [
      createTram(
        LINE_IDS[0],
        roundAt,
        isRevised ? { leaves: -5, reaches: 95 } : { leaves: -40, reaches: 45 },
      ),
      createTram(
        LINE_IDS[1],
        roundAt,
        isRevised ? { leaves: -40, reaches: 40 } : { leaves: -15, reaches: 65 },
      ),
    ],
    [roundAt, isRevised],
  );
  const [standing] = useState(() => createStandingTrams(startedAt));
  const board = useMemo(
    () => (selectedStopId ? createBoard(selectedStopId, startedAt, standing) : null),
    [selectedStopId, startedAt, standing],
  );
  const stopEvents = useMemo(() => [...lineEvidence, ...standing, ...trams], [standing, trams]);
  const [readSchematic] = useState(createZentrumSchematicReader);
  const layout = useMemo(() => readSchematic(stopEvents), [readSchematic, stopEvents]);
  const [getSign] = useState(() => createZentrumLineSignReader([]));
  const secondsLeft = Math.ceil((roundAt + REVISED_AT_MS - now) / 1_000);
  return (
    <main style={{ padding: 16 }}>
      <p role="status">
        <strong>Nachgestellt, keine echten Fahrten.</strong> Linien {LINE_IDS.join(" und ")},
        Kronenplatz → Marktplatz (Tunnel).{" "}
        {isRevised ? "Die Prognose hat die Reihenfolge umgedreht." : `Tausch in ${secondsLeft} s.`}
      </p>
      <p>
        Bahnen in Gegenrichtung stehen am Durlacher Tor und in der Augartenstraße, Nachbarlinien am
        Kongresszentrum, eine einzelne Bahn an der Werderstraße.
      </p>
      <ZentrumSchematic
        layout={layout}
        getSign={getSign}
        datedJourneyStopEvents={stopEvents}
        travelDatedJourneys={stopEvents}
        selectedStopId={selectedStopId}
        stopBoard={board}
        feedNow={now}
        isLoading={false}
        isFullscreen={false}
        isStacked={false}
        onSelectLine={() => {}}
        onSelectStop={setSelectedStopId}
        onChangeFullscreen={() => {}}
      />
    </main>
  );
}

createRoot(document.getElementById("root")!).render(<Demo />);
