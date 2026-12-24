import assert from "node:assert/strict";
import test from "node:test";
import "./support/render-hook.ts";
import "./support/register-tsx.ts";
import { createZentrumLineSignReader } from "../src/components/zentrum/line-sign.ts";
import { createDatedJourneyMotions } from "../src/lib/vehicle-positioning.ts";
import {
  buildZentrumSchematicReading,
  getZentrumSchematicVehicles,
} from "../src/lib/zentrum-schematic.ts";
import {
  findZentrumFacingVehicleIds,
  getZentrumTagPlace,
  getZentrumVehicleCover,
  isZentrumVehicleOnCapsule,
} from "../src/lib/zentrum-stop-stand.ts";
import { createStopEvent } from "./support/fixtures.ts";

const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { ZentrumSchematicCanvas } = await import(
  "../src/components/zentrum/ZentrumSchematicCanvas.tsx"
);

const start = Date.parse("2026-12-24T10:00:00Z");
const stops = ["kronenplatz", "durlacher-tor", "gottesauer-platz"];
/** Standing at Durlacher Tor from a minute in, riding there before. */
const ride = (id: string, lineId: string, stopPlaceIds: readonly string[]) =>
  createStopEvent({
    id,
    journeyRef: id,
    datedJourneyId: id,
    lineId,
    ptMode: "tram",
    calls: stopPlaceIds.map((stopPlaceId, index) => ({
      stopPlaceId,
      stopName: stopPlaceId,
      timetabledArrivalTime: new Date(start + index * 60_000).toISOString(),
      timetabledDepartureTime: new Date(start + index * 60_000 + 30_000).toISOString(),
    })),
  });
const east = ride("east", "1", stops);
const west = ride("west", "1", [...stops].reverse());
const neighbor = ride("neighbor", "2", [...stops].reverse());

const placeAt = (second: number, journeys = [east, west, neighbor]) => {
  const schematic = buildZentrumSchematicReading(journeys);
  const vehicles = getZentrumSchematicVehicles(
    schematic,
    journeys,
    start + second * 1_000,
    createDatedJourneyMotions(),
  );
  return { schematic, vehicles };
};

test("a tram stands on a capsule only at a stop", () => {
  assert.ok(isZentrumVehicleOnCapsule(placeAt(75, [east]).vehicles[0]));
  assert.ok(!isZentrumVehicleOnCapsule(placeAt(50, [east]).vehicles[0]));
});

test("an opened stop covers more of the tram standing there", () => {
  const [vehicle] = placeAt(75, [east]).vehicles;
  assert.equal(getZentrumVehicleCover(vehicle, undefined), "capsule");
  assert.equal(getZentrumVehicleCover(vehicle, "kronenplatz"), "capsule");
  assert.equal(getZentrumVehicleCover(vehicle, "durlacher-tor"), "opened");
  assert.equal(getZentrumVehicleCover(placeAt(50, [east]).vehicles[0], "durlacher-tor"), undefined);
});

test("only trams standing on one lane in opposite directions face each other", () => {
  const { schematic, vehicles } = placeAt(75);
  const facing = findZentrumFacingVehicleIds(vehicles, schematic.trackWidth);
  const idOf = (index: number) => vehicles[index].id;
  assert.deepEqual([...facing].sort(), [idOf(0), idOf(1)].sort());
  const same = placeAt(75, [east, ride("east-2", "1", stops)]);
  assert.equal(findZentrumFacingVehicleIds(same.vehicles, same.schematic.trackWidth).size, 0);
});

test("facing trams hang their tags apart, across or above and below", () => {
  const isFacing = true;
  assert.ok(getZentrumTagPlace(0, { isFacing }).shiftPercent > 50);
  assert.ok(getZentrumTagPlace(180, { isFacing }).shiftPercent < -50);
  assert.deepEqual(getZentrumTagPlace(90, { isFacing }), { shiftPercent: 0, isBelow: true });
  assert.deepEqual(getZentrumTagPlace(-90, { isFacing }), { shiftPercent: 0, isBelow: false });
});

test("a tag hangs below where the nearest stop's name stands above", () => {
  for (const isFacing of [false, true]) {
    const isBelow = (labelSide?: "above" | "above-right" | "below") =>
      getZentrumTagPlace(0, { isFacing, labelSide }).isBelow;
    assert.equal(isBelow(), false);
    assert.equal(isBelow("below"), false);
    assert.equal(isBelow("above"), true);
    assert.equal(isBelow("above-right"), true);
  }
});

test("arrows lie under the capsules, buttons and tags over them", async (t) => {
  t.mock.method(HTMLElement.prototype, "animate", () => new Animation());
  const { schematic, vehicles } = placeAt(75);
  const container = document.createElement("div");
  const root = createRoot(container);
  const chosen: string[] = [];
  const render = () =>
    act(async () =>
      root.render(
        createElement(ZentrumSchematicCanvas, {
          readingNow: start,
          schematic,
          vehicles,
          getSign: createZentrumLineSignReader([]),
          zoom: 1,
          planWidth: 1200,
          scrollRef: { current: null },
          onSelectVehicle: (id) => chosen.push(id),
          onSelectStop() {},
          onSelectLine() {},
          onHoverLines() {},
        }),
      ),
    );
  try {
    await render();
    const arrows = [...container.querySelectorAll(".zentrum-schematic-vehicle-arrow")];
    const layer = container.querySelector(".zentrum-schematic-capsule-layer");
    const buttons = [...container.querySelectorAll<HTMLElement>(".zentrum-schematic-vehicle")];
    assert.ok(layer);
    assert.equal(arrows.length, 3);
    assert.equal(buttons.length, 3);
    const follows = Node.DOCUMENT_POSITION_FOLLOWING;
    for (const arrow of arrows) assert.ok(arrow.compareDocumentPosition(layer) & follows);
    for (const button of buttons) assert.ok(layer.compareDocumentPosition(button) & follows);
    assert.deepEqual(
      arrows.map((arrow) => arrow.getAttribute("data-facing")),
      ["true", "true", null],
    );
    for (const button of buttons) await act(async () => button.click());
    assert.deepEqual(
      chosen,
      vehicles.map(({ id }) => id),
    );
  } finally {
    await act(async () => root.unmount());
  }
});
