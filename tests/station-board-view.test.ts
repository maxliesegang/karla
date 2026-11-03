import assert from "node:assert/strict";
import test from "node:test";
import "./support/render-hook.ts";
import "./support/register-tsx.ts";
import { parseStationBoardConfig } from "../src/station-board.ts";
import { createLine, createStopEvent } from "./support/fixtures.ts";

const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { StationBoardView } = await import("../src/components/StationBoardView.tsx");

test("a time without a prediction is muted and captioned, a predicted one is not", async () => {
  const feedNow = Date.parse("2026-08-23T11:55:00Z");
  const stopEvents = [
    createStopEvent({ id: "predicted", delayMinutes: 0 }),
    createStopEvent({ id: "timetabled", status: "scheduled", delayMinutes: undefined }),
  ];
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        createElement(StationBoardView, {
          stop: { id: "marktplatz", name: "Marktplatz" },
          stopEvents,
          stopEventBoard: null,
          network: { stops: [], lines: [createLine()] },
          stationBoardConfig: parseStationBoardConfig("?display=stop")!,
          feedNow,
        }),
      ),
    );
    const [predicted, timetabled] = container.querySelectorAll(".station-board-time");
    assert.equal(predicted.textContent, "14:00");
    assert.ok(!predicted.classList.contains("unmonitored"));
    assert.equal(timetabled.textContent, "14:00ohne Echtzeit");
    assert.ok(timetabled.classList.contains("unmonitored"));
  } finally {
    await act(async () => root.unmount());
  }
});
