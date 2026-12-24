import assert from "node:assert/strict";
import test from "node:test";

import { parseRoute, routePaths } from "../src/routing.ts";
import {
  describePanelChange,
  getViewLayout,
  getViewTitle,
  needsObservedNetwork,
  readsObservedNetwork,
  isStationBoardStopView,
} from "../src/view-layout.ts";

const JOURNEY = "kvv:22311:E:H:s26:161";
const OTHER_JOURNEY = "kvv:22311:E:H:s26:162";

const layoutFor = (
  hash: string,
  selection: Partial<Parameters<typeof getViewLayout>[0]["selection"]> = {},
  options: { isStationBoardMode?: boolean; nearbyReturnStopId?: string } = {},
) => {
  const route = parseRoute(hash);
  return getViewLayout({
    route,
    selection: {
      stopId: route.stopId || "europaplatz",
      lineId: route.lineId || undefined,
      addressId: route.addressId,
      hasSelectedStopEvent: Boolean(route.addressId),
      isRide: route.isRide,
      originStopId: route.originStopId,
      ...selection,
    },
    isStationBoardMode: options.isStationBoardMode ?? false,
    nearbyReturnStopId: options.nearbyReturnStopId,
  });
};

test("a stop is its board alone, and a line beside it opens the second panel", () => {
  const stop = layoutFor("#/stop/marktplatz");
  assert.equal(stop.activeView, "stop");
  assert.equal(stop.isStopBoardOnly, true);
  assert.equal(stop.hasPrimaryPanel, false);
  assert.equal(stop.hasStopEventBoard, true);
  assert.equal(stop.isSinglePanel, true);

  const line = layoutFor("#/stop/marktplatz/line/2");
  assert.equal(line.activeView, "line");
  assert.equal(line.hasPrimaryPanel, true);
  assert.equal(line.hasStopEventBoard, true);
  assert.equal(line.isSinglePanel, false);
});

test("the ride sets the board aside as soon as its line resolves", () => {
  const ride = layoutFor(`#/journey/${JOURNEY}/from/europaplatz`, {
    stopId: "europaplatz",
    lineId: "S11",
  });
  assert.equal(ride.isRideInView, true);
  assert.equal(ride.hasStopEventBoard, false);
  assert.equal(ride.isSinglePanel, true);

  // Still waiting for the boards to answer: the board must not flash open in the meantime.
  const pending = layoutFor(`#/journey/${JOURNEY}`, {
    stopId: "europaplatz",
    lineId: "S11",
    hasSelectedStopEvent: false,
  });
  assert.equal(pending.isRideInView, false);
  assert.equal(pending.hasStopEventBoard, false);
});

test("another journey of the same line is the same diagram, which glides rather than re-enters", () => {
  const before = layoutFor(`#/stop/marktplatz/line/2/journey/${JOURNEY}`);
  const after = layoutFor(`#/stop/marktplatz/line/2/journey/${OTHER_JOURNEY}`);
  assert.equal(before.primaryKey, after.primaryKey);
  assert.equal(describePanelChange(before, after), "none");
});

test("picking another line changes only the panel beside the board", () => {
  const before = layoutFor(`#/stop/marktplatz/line/2/journey/${JOURNEY}`);
  const after = layoutFor("#/stop/marktplatz/line/4");
  assert.equal(before.boardKey, after.boardKey);
  assert.notEqual(before.primaryKey, after.primaryKey);
  assert.equal(describePanelChange(before, after), "primary");
});

test("boarding a journey is a thing of its own, and leaving it comes back to the line", () => {
  const line = layoutFor(`#/stop/marktplatz/line/2/journey/${JOURNEY}`);
  const ride = layoutFor(`#/journey/${JOURNEY}/from/marktplatz`, { stopId: "marktplatz" });
  assert.notEqual(line.primaryKey, ride.primaryKey);
  assert.equal(describePanelChange(line, ride), "primary");
  assert.equal(describePanelChange(ride, line), "primary");
});

test("walking to another stop changes only the board beside the diagram", () => {
  const before = layoutFor("#/stop/marktplatz/line/2");
  const after = layoutFor("#/stop/europaplatz/line/2");
  assert.equal(before.primaryKey, after.primaryKey);
  assert.notEqual(before.boardKey, after.boardKey);
  assert.equal(describePanelChange(before, after), "board");
});

test("arriving from elsewhere changes both halves, and a refresh changes neither", () => {
  const home = layoutFor("#/experiment/center");
  const line = layoutFor("#/stop/marktplatz/line/2");
  assert.equal(describePanelChange(home, line), "both");
  assert.equal(describePanelChange(line, layoutFor("#/stop/marktplatz/line/2")), "none");
});

test("the home is its own page, and the three pages it names stand on their own", () => {
  const home = layoutFor("#/");
  assert.equal(home.activeView, "home");
  assert.equal(home.isHomeView, true);
  assert.equal(home.isStandaloneView, true);
  assert.equal(home.hasPrimaryPanel, true);
  assert.equal(home.hasStopEventBoard, false);
  assert.equal(home.isSinglePanel, true);

  for (const hash of ["#/experiment/center", "#/network/city"]) {
    const page = layoutFor(hash);
    assert.equal(page.isHomeView, false, hash);
    assert.equal(page.isStandaloneView, true, hash);
    assert.equal(page.hasStopEventBoard, false, hash);
    assert.equal(page.hasPrimaryPanel, true, hash);
  }
  // Separate pages are separate things in the panel: each re-enters on its own.
  assert.notEqual(
    layoutFor("#/experiment/center").primaryKey,
    layoutFor("#/network/city").primaryKey,
  );
});

test("the settings stand on their own, read no network, and step back up to the home", () => {
  const settings = layoutFor("#/settings");
  assert.equal(settings.activeView, "settings");
  assert.equal(settings.isStandaloneView, true);
  assert.equal(settings.hasPrimaryPanel, true);
  assert.equal(settings.hasStopEventBoard, false);
  assert.equal(settings.backPath, "/");
  assert.equal(readsObservedNetwork("settings"), false);
  const saved = layoutFor("#/saved");
  assert.equal(saved.isStandaloneView, true);
  assert.equal(saved.backPath, "/");
  assert.equal(needsObservedNetwork(parseRoute("#/saved")), false);
});

test("step up drops one level, and the nearby list returns to the page it corrected", () => {
  assert.equal(layoutFor("#/stop/marktplatz/line/2").backPath, "/stop/marktplatz");
  assert.equal(layoutFor("#/stop/marktplatz").backPath, "/");
  assert.equal(layoutFor("#/experiment/center").backPath, "/");
  assert.equal(layoutFor("#/experiment/center/stop/marktplatz").backPath, "/experiment/center");
  assert.equal(layoutFor("#/experiment/center/full/line/2").backPath, "/experiment/center/full");
  assert.equal(
    layoutFor("#/nearby", {}, { nearbyReturnStopId: "marktplatz" }).backPath,
    "/stop/marktplatz",
  );
  assert.equal(layoutFor("#/nearby").backPath, "/");
});

test("an unattended station board is the stop view alone, and reads nothing else", () => {
  const board = layoutFor("#/stop/marktplatz", {}, { isStationBoardMode: true });
  assert.equal(board.isStationBoardView, true);
  assert.equal(board.hasPrimaryPanel, false);
  assert.equal(board.hasStopEventBoard, false);
  assert.equal(isStationBoardStopView("experiment", true), false);
  assert.equal(isStationBoardStopView("stop", false), false);
});

test("the observation cycle is only read from where a view actually shows it", () => {
  assert.equal(readsObservedNetwork("home"), false);
  assert.equal(readsObservedNetwork("experiment"), true);
  assert.equal(readsObservedNetwork("network"), true);
  assert.equal(readsObservedNetwork("nearby"), true);
  assert.equal(readsObservedNetwork("line"), false);
  assert.equal(readsObservedNetwork("stop"), false);
});

test("the observation is first read where an address needs it, not at a bare stop", () => {
  const needs = (hash: string) => needsObservedNetwork(parseRoute(hash));
  assert.equal(needs("#/"), false);
  assert.equal(needs("#/settings"), false);
  assert.equal(needs("#/stop/marktplatz"), false);
  assert.equal(needs("#/network"), true);
  assert.equal(needs("#/nearby"), true);
  assert.equal(needs("#/experiment/center"), true);
  assert.equal(needs("#/line/2"), true);
  assert.equal(needs("#/stop/marktplatz/line/2"), true);
  assert.equal(needs(`#/stop/marktplatz/journey/${JOURNEY}`), true);
  assert.equal(needs(`#/journey/${JOURNEY}`), true);
});

test("the plan is lit by a followed line or by an opened stop, and the address says which", () => {
  const opened = parseRoute("#/experiment/center/full/stop/marktplatz");
  assert.equal(opened.view, "experiment");
  assert.equal(opened.zentrumStopId, "marktplatz");
  assert.equal(opened.zentrumLineId, "");
  assert.equal(opened.isMapFullscreen, true);
  assert.equal(
    routePaths.zentrum({ stopId: "marktplatz" }, true),
    "/experiment/center/full/stop/marktplatz",
  );
  assert.equal(routePaths.zentrum({ lineId: "S1" }), "/experiment/center/line/S1");
  assert.equal(routePaths.zentrum(), "/experiment/center");
});

test("hidden experiment map addresses open the Zentrum with the same selection and size", () => {
  for (const map of ["geo", "region"] as const) {
    assert.deepEqual(parseRoute(routePaths.map(map)), parseRoute(routePaths.zentrum()));
    for (const isFullscreen of [false, true]) {
      const path = routePaths.map(map, "durlach-bahnhof", isFullscreen);
      assert.deepEqual(
        parseRoute(path),
        parseRoute(routePaths.zentrum({ stopId: "durlach-bahnhof" }, isFullscreen)),
      );
      assert.equal(layoutFor(path).backPath, routePaths.zentrum({}, isFullscreen));
    }
  }
});

test("experiment map paths carry their map, stop and size", () => {
  assert.equal(routePaths.map("geo"), "/experiment/geo");
  assert.equal(
    routePaths.map("geo", "durlach-bahnhof", true),
    "/experiment/geo/full/stop/durlach-bahnhof",
  );
  assert.equal(routePaths.map("region", "entenfang"), "/experiment/region/stop/entenfang");
});

test("the experiment page opens the Zentrum plan", () => {
  assert.equal(routePaths.experiment(), "/experiment");
  assert.deepEqual(parseRoute(routePaths.experiment()), parseRoute(routePaths.zentrum()));
  assert.deepEqual(parseRoute("#/experiment"), parseRoute("#/experiment/center"));
});

test("the tab names what is in view, and the home keeps the app's own title", () => {
  const titleOf = (title: Partial<Parameters<typeof getViewTitle>[0]>) =>
    getViewTitle({
      activeView: "stop",
      stopName: "Marktplatz",
      lineId: undefined,
      destination: undefined,
      isRide: false,
      isStopMissing: false,
      ...title,
    });
  assert.equal(titleOf({}), "Marktplatz");
  assert.equal(titleOf({ activeView: "home" }), undefined);
  const line = { activeView: "line", lineId: "2" } as const;
  assert.equal(titleOf(line), "Linie 2 ab Marktplatz");
  const journey = { ...line, destination: "Wolfartsweier" };
  assert.equal(titleOf(journey), "Linie 2 nach Wolfartsweier ab Marktplatz");
  assert.equal(titleOf({ ...journey, isRide: true }), "Linie 2 nach Wolfartsweier");
  assert.equal(titleOf({ isStopMissing: true }), "Haltestelle nicht gefunden");
});
