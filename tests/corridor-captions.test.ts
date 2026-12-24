import assert from "node:assert/strict";
import test from "node:test";
import type { StopEvent, StopPlacePart } from "../src/data/transit-types.ts";
import { getCorridorCaption, getCorridorStopEventNotes } from "../src/lib/corridor-captions.ts";
import { createStopEvent } from "./support/fixtures.ts";

const parts: StopPlacePart[] = [
  { id: "oben", name: "Oben", stopPointId: "street" },
  { id: "unten", name: "Unten", stopPointId: "tunnel" },
];

const stopEvent = (id: string, overrides: Partial<StopEvent> = {}): StopEvent =>
  createStopEvent({
    id,
    lineId: "2",
    ptMode: "tram",
    destinationText: "Knielingen Nord",
    minutesUntilDeparture: 4,
    bay: "3",
    bayKind: "track",
    boardingStopPlaceId: "europaplatz",
    boardingStopPointId: "street",
    status: "realtime",
    delayMinutes: 0,
    timetabledDepartureTime: "2026-08-24T12:04:00+02:00",
    ...overrides,
  });

const corridor = { destinationNoteById: new Map<string, string>() };

test("a shared bay is stated once, with the part of the stop it is in", () => {
  const stopEvents = [stopEvent("a"), stopEvent("b")];
  const caption = getCorridorCaption(stopEvents, parts);
  assert.equal(caption.boardingText, "Oben · Gleis 3");
  assert.equal(caption.spokenBoardingText, "Oben, Gleis 3");
  assert.deepEqual(getCorridorStopEventNotes(stopEvents[0], corridor, caption).notes, []);
  // A board read at one part does not repeat it.
  assert.equal(getCorridorCaption(stopEvents, []).boardingText, "Gleis 3");
});

test("alternating bays are stated by the journeys alone", () => {
  const stopEvents = [stopEvent("a", { bay: "5" }), stopEvent("b"), stopEvent("c", { bay: "5" })];
  const caption = getCorridorCaption(stopEvents, parts);
  assert.equal(caption.boardingText, "Oben");
  assert.deepEqual(getCorridorStopEventNotes(stopEvents[0], corridor, caption).notes, ["Gleis 5"]);
});

test("a direction claims no part and no bay its journeys do not agree on", () => {
  const twoParts = [stopEvent("a"), stopEvent("b", { boardingStopPointId: "tunnel", bay: "1(U)" })];
  assert.equal(getCorridorCaption(twoParts, parts).boardingText, undefined);
  const unstated = [stopEvent("a"), stopEvent("b", { bay: "" })];
  assert.equal(getCorridorCaption(unstated, parts).boardingText, "Oben");
});

test("a warning moves to the direction only where every running journey carries it", () => {
  const steps = { vehicleAccess: "notStepFree" } as const;
  const all = [
    stopEvent("a", steps),
    stopEvent("b", { status: "cancelled" }),
    stopEvent("c", steps),
  ];
  const shared = getCorridorCaption(all, parts);
  assert.deepEqual(shared.warnings, ["nicht barrierefrei"]);
  assert.deepEqual(getCorridorStopEventNotes(all[0], corridor, shared).warnings, []);

  const mixed = [stopEvent("a", steps), stopEvent("b")];
  const own = getCorridorCaption(mixed, parts);
  assert.deepEqual(own.warnings, []);
  assert.deepEqual(getCorridorStopEventNotes(mixed[0], corridor, own).warnings, [
    "nicht barrierefrei",
  ]);
  // One journey alone says nothing about the direction.
  assert.deepEqual(getCorridorCaption([all[0]], parts).warnings, []);
});

test("an operator's note moves to the direction only where every running journey carries it", () => {
  const detour = { serviceNote: "Umleitung" } as const;
  const all = [stopEvent("a", detour), stopEvent("b", { ...detour, status: "diverted" })];
  const shared = getCorridorCaption(all, parts);
  assert.deepEqual(shared.warnings, ["Umleitung"]);
  assert.deepEqual(getCorridorStopEventNotes(all[1], corridor, shared).warnings, []);

  const onward = { serviceNote: "70 Heidehof" } as const;
  const mixed = [stopEvent("a", onward), stopEvent("b", onward), stopEvent("c")];
  const own = getCorridorCaption(mixed, parts);
  assert.deepEqual(own.notes, []);
  assert.deepEqual(getCorridorStopEventNotes(mixed[0], corridor, own).notes, ["70 Heidehof"]);
  assert.deepEqual(getCorridorCaption(mixed.slice(0, 2), parts).notes, ["70 Heidehof"]);
});

test("a cancelled journey states its reason", () => {
  const cancelled = stopEvent("a", { status: "cancelled", serviceNote: "Technische Störung" });
  const caption = getCorridorCaption([cancelled, stopEvent("b"), stopEvent("c")], parts);
  assert.deepEqual(getCorridorStopEventNotes(cancelled, corridor, caption), {
    notes: ["Technische Störung"],
    warnings: [],
  });
});
