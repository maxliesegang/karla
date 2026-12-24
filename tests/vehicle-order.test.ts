import assert from "node:assert/strict";
import test from "node:test";
import type { Call } from "../src/data/transit-types.ts";
import {
  createDatedJourneyMotions,
  getDatedJourneyPlacements,
  type DatedJourneyMotions,
  type DatedJourneyPlacement,
} from "../src/lib/vehicle-positioning.ts";
import { getCorrectionMs } from "../src/lib/vehicle-trajectory-animation.ts";
import { createCall } from "./support/calls.ts";
import { createStopEvent } from "./support/fixtures.ts";

const start = Date.parse("2026-12-24T10:00:00Z");
const call = createCall(start);
const run = (journeyRef: string, calls: readonly Call[]) => ({
  stopEvent: createStopEvent({ id: journeyRef, journeyRef, calls }),
});
/** The leader leaves A at 0 and reaches B at `arrival`; the follower leaves half a minute later. */
const leader = (arrival: number) =>
  run("order-leader", [call("a", 0), call("b", arrival), call("c", arrival + 3)]);
const follower = (arrival: number, departure = 0.5) =>
  run("order-follower", [call("a", departure), call("b", arrival), call("c", arrival + 3)]);

const distance = (placement: DatedJourneyPlacement | null) => {
  assert.ok(placement);
  return "abc".indexOf(placement.fromStopId) + placement.progress;
};
const place = (
  motions: DatedJourneyMotions,
  journeys: Parameters<typeof getDatedJourneyPlacements>[1],
  second: number,
) => getDatedJourneyPlacements(motions, journeys, start + second * 1_000);

/** Both drawn on A–B in order, a minute in. */
const drawInOrder = () => {
  const motions = createDatedJourneyMotions();
  for (let second = 0; second <= 60; second += 1)
    place(motions, [leader(2), follower(2.5)], second);
  return motions;
};

test("a small contradiction keeps the order: the one behind arrives just after the one ahead", () => {
  const motions = drawInOrder();
  const reachedAt = [0, 0];
  let previous = [0, 0];
  for (let second = 61; second <= 160; second += 1) {
    // Twenty-four seconds the wrong way round.
    const shown = place(motions, [leader(2.4), follower(2)], second);
    const distances = shown.map(distance);
    for (const [index, at] of distances.entries()) {
      assert.ok(at >= previous[index], `reversed at ${second}s`);
      assert.equal(shown[index]?.motion, "travelled");
      if (at >= 1 && !reachedAt[index]) reachedAt[index] = second;
    }
    if (distances[0] < 1) assert.ok(distances[0] > distances[1], `overtaken at ${second}s`);
    previous = distances;
  }
  assert.ok(reachedAt[0] >= 143 && reachedAt[0] <= 145);
  assert.ok(reachedAt[1] - reachedAt[0] >= 4 && reachedAt[1] - reachedAt[0] <= 6);
});

test("a clear contradiction sends both to their readings in the same tick", () => {
  const motions = drawInOrder();
  const before = place(motions, [leader(2), follower(2.5)], 61).map(distance);
  assert.ok(before[0] > before[1]);
  const journeys = [leader(4), follower(1.25)];
  const exchanged = place(motions, journeys, 62);
  const after = exchanged.map(distance);
  assert.deepEqual(
    exchanged.map((placement) => placement?.motion),
    ["exchanged", "exchanged"],
  );
  assert.ok(after[0] < before[0], "the one ahead goes back");
  assert.ok(after[1] > before[1], "the one behind goes forward");
  assert.ok(after[1] > after[0]);

  // From then on both only travel forward, in the new order.
  let previous = after;
  for (let second = 63; second <= 240; second += 1) {
    const shown = place(motions, journeys, second);
    const distances = shown.map(distance);
    for (const [index, at] of distances.entries()) {
      assert.ok(at >= previous[index], `reversed at ${second}s`);
      assert.equal(shown[index]?.motion, "travelled");
    }
    assert.ok(distances[1] >= distances[0]);
    previous = distances;
  }
});

test("the new order is not given up again for a small contradiction", () => {
  const motions = drawInOrder();
  place(motions, [leader(4), follower(2)], 100);
  const exchanged = place(motions, [leader(4), follower(2)], 101);
  assert.ok(distance(exchanged[1]) > distance(exchanged[0]));
  const kept = place(motions, [leader(2.2), follower(2.6)], 102);
  assert.ok(kept.every((placement) => placement?.motion === "travelled"));
  assert.ok(distance(kept[1]) > distance(kept[0]));
});

test("until the reading has the one behind ahead, it stays behind", () => {
  const motions = drawInOrder();
  // Due to arrive a minute before the leader, yet still behind it now.
  const journeys = [leader(3), follower(2, 0.9)];
  let wasExchanged = false;
  let previous = place(motions, journeys, 61).map(distance);
  for (let second = 62; second <= 130; second += 1) {
    const shown = place(motions, journeys, second);
    const distances = shown.map(distance);
    if (shown[1]?.motion === "exchanged") wasExchanged = true;
    else if (!wasExchanged) assert.ok(distances[0] > distances[1], `slid past at ${second}s`);
    previous = distances;
  }
  assert.ok(wasExchanged);
  assert.ok(previous[1] > previous[0]);
});

test("a tunnel and the street above it are two links, so passing there is free", () => {
  const at = (stopPointId: string, placed: Call): Call => ({ ...placed, stopPointId });
  const above = (arrival: number) =>
    run("order-above", [at("a", call("a", 0)), at("b1", call("b", arrival))]);
  const below = (arrival: number) =>
    run("order-below", [at("a", call("a", 0.5)), at("b2", call("b", arrival))]);
  const motions = createDatedJourneyMotions();
  for (let second = 0; second <= 60; second += 1) place(motions, [above(4), below(1.5)], second);
  const shown = place(motions, [above(4), below(1.5)], 80);
  assert.ok(distance(shown[1]) > distance(shown[0]));
  assert.ok(shown.every((placement) => placement?.motion === "travelled"));
});

test("journeys travelling as one train stay together", () => {
  const motions = createDatedJourneyMotions();
  const portions = ["order-front", "order-rear"].map((ref) =>
    run(ref, [call("a", 0), call("b", 2), call("c", 4)]),
  );
  for (let second = 0; second <= 200; second += 1) {
    const [front, rear] = place(motions, portions, second);
    assert.equal(distance(front), distance(rear));
  }
});

test("a mark placed in one view is not placed again by the next in the same tick", () => {
  const motions = drawInOrder();
  const both = place(motions, [leader(4), follower(1.25)], 61);
  const alone = place(motions, [follower(1.25)], 61);
  assert.equal(alone[0], both[1]);
});

test("an exchange is painted faster than a correction", () => {
  assert.equal(getCorrectionMs("exchanged"), 1_000);
  assert.equal(getCorrectionMs("travelled"), 3_000);
});
