import assert from "node:assert/strict";
import test from "node:test";
import type { Call } from "../src/data/transit-types.ts";
import { getRideProgress } from "../src/lib/ride-progress.ts";
import {
  getSpokenStopName,
  getStopAnnouncement,
  isNewStopAnnouncement,
} from "../src/lib/stop-announcements.ts";

const createCall = (stopId: string, minute: number): Call => {
  const time = new Date(Date.parse("2026-08-29T10:00:00Z") + minute * 60_000).toISOString();
  return {
    stopName: stopId,
    stopPlaceId: stopId,
    timetabledArrivalTime: time,
    timetabledDepartureTime: time,
  };
};

const calls = [
  createCall("Europaplatz", 0),
  createCall("Herrenstraße", 2),
  createCall("Marktplatz", 4),
  createCall("Kronenplatz", 6),
  createCall("Durlach", 12),
];
const journey = { lineName: "1", destinationText: "Durlach Bahnhof" };
const at = (minute: number, options: { origin?: string; alighting?: string } = {}) =>
  getStopAnnouncement(
    calls,
    getRideProgress(calls, Date.parse("2026-08-29T10:00:00Z") + minute * 60_000, {
      originStopId: options.origin,
      alightingStopId: options.alighting,
    }),
    journey,
  );

test("announces the next stop by the timetable, without the rider's position", () => {
  assert.deepEqual(at(0.5), { stage: 2, text: "Nächster Halt: Herrenstraße.", vibrates: false });
  assert.equal(at(2.5)?.text, "Nächster Halt: Marktplatz.");
});

test("waiting, follows the vehicle towards the Einstieg, then names it by line and direction", () => {
  const waiting = (minute: number) => at(minute, { origin: "Kronenplatz" });
  assert.deepEqual(waiting(0.5), {
    stage: 2,
    text: "Nächster Halt: Herrenstraße. Noch 2 Halte bis zum Einstieg.",
    vibrates: false,
  });
  assert.equal(waiting(2.5)?.text, "Nächster Halt: Marktplatz. Noch 1 Halt bis zum Einstieg.");
  assert.deepEqual(waiting(4.5), {
    stage: 6,
    text: "Linie 1 nach Durlach Bahnhof. Nächster Halt: Kronenplatz. Dein Einstieg.",
    vibrates: true,
  });
  // Aboard, the stops ahead of the rider again, at a later stage than any said while waiting.
  assert.deepEqual(waiting(6.5), {
    stage: 8,
    text: "Nächster Halt: Durlach. Endhaltestelle.",
    vibrates: false,
  });
});

test("names the Ausstieg two stops out and as the next stop", () => {
  assert.equal(
    at(0.5, { alighting: "Marktplatz" })?.text,
    "Nächster Halt: Herrenstraße. Danach dein Ausstieg: Marktplatz.",
  );
  assert.deepEqual(at(2.5, { alighting: "Marktplatz" }), {
    stage: 4,
    text: "Nächster Halt: Marktplatz. Dein Ausstieg.",
    vibrates: true,
  });
});

test("calls the Ausstieg again shortly before it, on a long link only", () => {
  assert.equal(at(3.6, { alighting: "Marktplatz" })?.stage, 4);
  assert.equal(at(6.5, { alighting: "Durlach" })?.text, "Nächster Halt: Durlach. Dein Ausstieg.");
  assert.deepEqual(at(11, { alighting: "Durlach" }), {
    stage: 9,
    text: "Gleich: Durlach. Dein Ausstieg.",
    vibrates: true,
  });
});

test("says the last stop is the end of the line, and nothing once the ride is over", () => {
  assert.equal(at(6.5)?.text, "Nächster Halt: Durlach. Endhaltestelle.");
  assert.equal(at(13), undefined);
  assert.equal(at(4.5, { alighting: "Marktplatz" }), undefined);
});

test("a stage is announced once, even when the reading steps back", () => {
  const herrenstrasse = { stage: 2, text: "Nächster Halt: Herrenstraße.", vibrates: false };
  const marktplatz = {
    stage: 4,
    text: "Nächster Halt: Marktplatz. Dein Ausstieg.",
    vibrates: true,
  };
  const imminent = { stage: 5, text: "Gleich: Marktplatz. Dein Ausstieg.", vibrates: true };
  assert.equal(isNewStopAnnouncement(undefined, herrenstrasse), true);
  assert.equal(isNewStopAnnouncement(herrenstrasse, marktplatz), true);
  assert.equal(isNewStopAnnouncement(marktplatz, herrenstrasse), false);
  assert.equal(isNewStopAnnouncement(marktplatz, imminent), true);
  // A delay pushing the countdown back over a minute does not repeat the call.
  assert.equal(isNewStopAnnouncement(imminent, marktplatz), false);
  assert.equal(
    isNewStopAnnouncement(herrenstrasse, {
      ...herrenstrasse,
      text: "Nächster Halt: Herrenstraße. Danach dein Ausstieg: Marktplatz.",
    }),
    true,
  );
});

test("says stop names as a person would, not as the feed spells them", () => {
  assert.equal(getSpokenStopName("Kronenplatz (U)"), "Kronenplatz");
  assert.equal(getSpokenStopName("Marktplatz (Kaiserstraße U)"), "Marktplatz");
  assert.equal(
    getSpokenStopName("Durlacher Tor/KIT-Campus Süd (U)"),
    "Durlacher Tor, KIT-Campus Süd",
  );
  assert.equal(getSpokenStopName("Halle(Saale)Hbf"), "Halle Hauptbahnhof");
  assert.equal(getSpokenStopName("Rintheimer Str."), "Rintheimer Straße");
  assert.equal(getSpokenStopName("Hauptstr."), "Hauptstraße");
});

test("a second bay of the stop just left is not announced as a new stop", () => {
  const twoBays = [
    createCall("Durlacher Tor", 0),
    { ...createCall("Europaplatz", 2), bay: "Gleis 3" },
    { ...createCall("Europaplatz", 3), bay: "Gleis 5" },
    createCall("Mühlburger Tor", 5),
  ];
  const announce = (minute: number) =>
    getStopAnnouncement(
      twoBays,
      getRideProgress(twoBays, Date.parse("2026-08-29T10:00:00Z") + minute * 60_000),
      journey,
    );
  assert.equal(announce(0.5)?.text, "Nächster Halt: Europaplatz.");
  assert.equal(announce(2.5), undefined);
  assert.equal(announce(3.5)?.text, "Nächster Halt: Mühlburger Tor. Endhaltestelle.");
});
