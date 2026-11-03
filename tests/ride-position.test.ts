import assert from "node:assert/strict";
import test from "node:test";
import type { Call } from "../src/data/transit-types.ts";
import {
  getRidePosition,
  MAX_RIDE_POSITION_FIX_ACCURACY_METERS,
} from "../src/lib/ride-position.ts";
import { getRideProgress } from "../src/lib/ride-progress.ts";

/** Roughly 111 m of latitude per 0.001°, which keeps the fixtures readable as distances. */
const createCall = (
  stopId: string,
  latitude: number | undefined,
  longitude: number | undefined,
  minute: number,
): Call => ({
  stopName: stopId,
  stopPlaceId: stopId,
  latitude,
  longitude,
  timetabledArrivalTime: `2026-08-29T10:${String(minute).padStart(2, "0")}:00Z`,
  timetabledDepartureTime: `2026-08-29T10:${String(minute).padStart(2, "0")}:00Z`,
});

const calls = [
  createCall("a", 49.0, 8.4, 0),
  createCall("b", 49.01, 8.4, 4),
  createCall("c", 49.02, 8.4, 8),
];

test("places a fix on the link it is running along", () => {
  const placement = getRidePosition(calls, {
    latitude: 49.0075,
    longitude: 8.4,
    accuracyMeters: 20,
  });
  assert.equal(placement?.nextCallIndex, 1);
  assert.ok(Math.abs((placement?.linkProgress ?? 0) - 0.75) < 0.02);
  assert.ok((placement?.metersToNextCall ?? 0) < 300);
});

test("names the following stop once the vehicle has left one behind", () => {
  const placement = getRidePosition(calls, {
    latitude: 49.015,
    longitude: 8.4,
    accuracyMeters: 20,
  });
  assert.equal(placement?.nextCallIndex, 2);
});

test("refuses a fix too coarse to tell one stop from the next", () => {
  assert.equal(
    getRidePosition(calls, {
      latitude: 49.0075,
      longitude: 8.4,
      accuracyMeters: MAX_RIDE_POSITION_FIX_ACCURACY_METERS + 1,
    }),
    null,
  );
});

test("refuses a fix that is nowhere near the line", () => {
  assert.equal(
    getRidePosition(calls, { latitude: 49.0075, longitude: 8.5, accuracyMeters: 20 }),
    null,
  );
});

test("will not span a link across a call the feed gave no coordinates for", () => {
  const gapped = [calls[0], createCall("b", undefined, undefined, 4), calls[2]];
  assert.equal(
    getRidePosition(gapped, { latitude: 49.0075, longitude: 8.4, accuracyMeters: 20 }),
    null,
  );
});

test("the timetable settles a line that passes the same ground twice", () => {
  const loop = [
    createCall("a", 49.0, 8.4, 0),
    createCall("b", 49.01, 8.4, 4),
    createCall("c", 49.0, 8.4, 8),
    createCall("d", 48.99, 8.4, 12),
  ];
  const fix = { latitude: 49.005, longitude: 8.4, accuracyMeters: 20 };
  assert.equal(getRidePosition(loop, fix, 1)?.nextCallIndex, 1);
  assert.equal(getRidePosition(loop, fix, 2)?.nextCallIndex, 2);
});

const feedNow = Date.parse("2026-08-29T10:03:00Z");

test("the ride reads its next stop from the position rather than from the timetable", () => {
  // The timetable has the vehicle already past b; the rider is in fact still short of it.
  const late = [
    createCall("a", 49.0, 8.4, 0),
    createCall("b", 49.01, 8.4, 1),
    createCall("c", 49.02, 8.4, 9),
  ];
  const progress = getRideProgress(late, feedNow, {
    fix: {
      latitude: 49.005,
      longitude: 8.4,
      accuracyMeters: 20,
    },
  });
  assert.equal(progress.source, "position");
  assert.equal(progress.nextCall?.stopName, "b");
  assert.equal(progress.passedCallCount, 1);
  assert.equal(getRideProgress(late, feedNow).nextCall?.stopName, "c");
});

test("counts the minutes down by how much of the link is left", () => {
  const progress = getRideProgress(calls, feedNow, {
    fix: {
      latitude: 49.0075,
      longitude: 8.4,
      accuracyMeters: 20,
    },
  });
  // A quarter of a four-minute link is left, whatever the clock says about it.
  assert.equal(progress.minutesToNextCall, 1);
  assert.ok((progress.metersToNextCall ?? 0) > 0);
});

test("falls back to the timetable when the fix cannot be placed", () => {
  const progress = getRideProgress(calls, feedNow, {
    fix: {
      latitude: 49.0075,
      longitude: 8.5,
      accuracyMeters: 20,
    },
  });
  assert.equal(progress.source, "schedule");
  assert.deepEqual(
    { next: progress.nextCall?.stopName, minutes: progress.minutesToNextCall },
    {
      next: getRideProgress(calls, feedNow).nextCall?.stopName,
      minutes: getRideProgress(calls, feedNow).minutesToNextCall,
    },
  );
});

test("a position cannot restart a ride the journey has already finished", () => {
  const finished = getRideProgress(calls, Date.parse("2026-08-29T10:30:00Z"), {
    fix: {
      latitude: 49.0075,
      longitude: 8.4,
      accuracyMeters: 20,
    },
  });
  assert.equal(finished.isFinished, true);
  assert.equal(finished.source, "schedule");
});

test("an Ausstieg the position has passed ends the ride", () => {
  const progress = getRideProgress(calls, feedNow, {
    alightingStopId: "a",
    fix: {
      latitude: 49.0075,
      longitude: 8.4,
      accuracyMeters: 20,
    },
  });
  assert.equal(progress.isFinished, true);
  assert.equal(progress.finalCall?.stopName, "a");
});

test("waits at the boarding stop until the vehicle has left it, whatever the position says", () => {
  // The vehicle is due at b in two minutes; the rider stands on b's platform.
  const waiting = getRideProgress(calls, Date.parse("2026-08-29T10:02:00Z"), {
    originStopId: "b",
    alightingStopId: "c",
    fix: { latitude: 49.0101, longitude: 8.4, accuracyMeters: 20 },
  });
  assert.equal(waiting.isBoarding, true);
  assert.equal(waiting.source, "schedule");
  assert.equal(waiting.nextCall?.stopName, "b");
  assert.equal(waiting.minutesToNextCall, 2);
  assert.equal(waiting.stopsToAlighting, 1);
  assert.equal(waiting.isAlightingNext, false);

  const riding = getRideProgress(calls, Date.parse("2026-08-29T10:05:00Z"), {
    originStopId: "b",
    alightingStopId: "c",
  });
  assert.equal(riding.isBoarding, false);
  assert.equal(riding.nextCall?.stopName, "c");
  assert.equal(riding.isAlightingNext, true);
});

test("a boarding stop called at two bays in a row is waited at until the vehicle leaves the second", () => {
  const twoBays = [
    createCall("a", 49.0, 8.4, 0),
    { ...createCall("b", 49.01, 8.4, 4), bay: "Gleis 3" },
    { ...createCall("b", 49.01, 8.4, 5), bay: "Gleis 5" },
    createCall("c", 49.02, 8.4, 9),
  ];
  const betweenBays = getRideProgress(twoBays, Date.parse("2026-08-29T10:04:30Z"), {
    originStopId: "b",
  });
  assert.equal(betweenBays.isBoarding, true);
  assert.equal(betweenBays.nextCall?.bay, "Gleis 5");
  const left = getRideProgress(twoBays, Date.parse("2026-08-29T10:05:30Z"), { originStopId: "b" });
  assert.equal(left.isBoarding, false);
  assert.equal(left.nextCall?.stopName, "c");
});

test("waiting, the ride says where the vehicle is and how many stops it still makes first", () => {
  const route = [
    createCall("a", 49.0, 8.4, 0),
    createCall("b", 49.01, 8.4, 2),
    { ...createCall("c", 49.02, 8.4, 4), bay: "Gleis 3" },
    { ...createCall("c", 49.02, 8.4, 5), bay: "Gleis 5" },
    createCall("d", 49.03, 8.4, 7),
    createCall("e", 49.04, 8.4, 9),
    createCall("f", 49.05, 8.4, 11),
  ];
  const waiting = getRideProgress(route, Date.parse("2026-08-29T10:00:30Z"), {
    originStopId: "d",
    alightingStopId: "f",
  });
  assert.equal(waiting.nextCall?.stopName, "d");
  assert.equal(waiting.approach?.call.stopName, "b");
  // b and c, its two bays one stop.
  assert.equal(waiting.approach?.stopsToBoarding, 2);
  assert.equal(waiting.stopsToAlighting, 2);

  const arriving = getRideProgress(route, Date.parse("2026-08-29T10:05:30Z"), {
    originStopId: "d",
  });
  assert.equal(arriving.approach, undefined);

  const riding = getRideProgress(route, Date.parse("2026-08-29T10:01:00Z"), {
    originStopId: "a",
    alightingStopId: "d",
  });
  assert.equal(riding.approach, undefined);
  assert.equal(riding.stopsToAlighting, 3);
});
