import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import type { Call, StopEvent } from "../src/data/transit-types.ts";
import { createZentrumSchematicReader } from "../src/lib/zentrum-schematic.ts";
import {
  parseZentrumPlanSnapshot,
  serializeZentrumPlanSnapshot,
  trimToZentrumCalls,
} from "../src/lib/zentrum-plan-snapshot.ts";
import { createStopEvent } from "./support/fixtures.ts";

const samples: { lineId: string; calls: Call[] }[] = JSON.parse(
  readFileSync(new URL("./support/zentrum-stop-bays.json", import.meta.url), "utf8"),
);

const outsideCall = (name: string, offset: number): Call => ({
  stopName: name,
  stopPointId: `de:08215:${name}`,
  latitude: 49 + offset / 100,
  longitude: 8.3 + offset / 100,
});

/** The fixture's journeys with the rest of their way outside the plan around them. */
const fullJourneys: StopEvent[] = samples.map((sample, index) =>
  createStopEvent({
    id: `journey-${index}`,
    lineId: sample.lineId,
    calls: [
      { ...outsideCall(`start-${index}`, -4), timetabledDepartureTime: "2026-12-18T10:00:00Z" },
      ...[3, 2, 1].map((step) => outsideCall(`before-${index}-${step}`, -step)),
      ...sample.calls,
      ...[1, 2, 3].map((step) => outsideCall(`after-${index}-${step}`, step)),
      { ...outsideCall(`end-${index}`, 4), timetabledArrivalTime: "2026-12-18T11:00:00Z" },
    ],
  }),
);

test("a kept journey holds its Zentrum calls and two calls either side", () => {
  const journey = createStopEvent({
    lineId: "2",
    calls: [
      outsideCall("a", 1),
      outsideCall("b", 2),
      outsideCall("c", 3),
      { stopName: "Europaplatz", stopPlaceId: "europaplatz" },
      outsideCall("d", 4),
      outsideCall("e", 5),
      outsideCall("f", 6),
      outsideCall("g", 7),
      outsideCall("h", 8),
      { stopName: "Marktplatz", stopPlaceId: "marktplatz" },
    ],
  });
  assert.deepEqual(
    trimToZentrumCalls(journey)?.calls?.map(({ stopName }) => stopName),
    ["b", "c", "Europaplatz", "d", "e", "g", "h", "Marktplatz"],
  );
  assert.equal(
    trimToZentrumCalls(createStopEvent({ calls: [outsideCall("a", 1), outsideCall("b", 2)] })),
    undefined,
  );
});

test("the plan laid out from kept journeys is the plan they were kept from", () => {
  const full = createZentrumSchematicReader()(fullJourneys);
  const kept = parseZentrumPlanSnapshot(serializeZentrumPlanSnapshot(fullJourneys));
  assert.ok(kept);
  assert.ok(full.lineIds.length > 0);
  assert.equal(createZentrumSchematicReader()(kept).layoutKey, full.layoutKey);
});

test("anything not shaped like kept journeys is ignored", () => {
  for (const stored of [null, "", "not json", "{}", "[]", '[{"lineId":2}]', '[{"lineId":"2"}]'])
    assert.equal(parseZentrumPlanSnapshot(stored), undefined);
});
