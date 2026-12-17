import assert from "node:assert/strict";
import test from "node:test";
import { TriasClient } from "../src/data/trias-client.ts";
import { OtherDatedJourneyError, TriasError } from "../src/data/trias-parsers.ts";
import { triasReply, triasStopEvent, triasStopEvents, triasTripInfo } from "./support/trias.ts";

const RESPONDED_AT = "2026-10-17T21:01:46Z";

const stopEventsReply = (ref: string) =>
  triasStopEvents(RESPONDED_AT, [
    triasStopEvent({
      current: {
        ref,
        name: "KA Europaplatz",
        bay: "Gleis 3",
        departure: { timetabled: "2026-10-17T21:05:00Z" },
      },
    }),
  ]);

/** A proxy answering from `reply`, recording every request. */
function createProxy(reply: (url: URL) => Response | Promise<Response>) {
  const requests: URL[] = [];
  const fetchFn = (async (input: URL | RequestInfo) => {
    const url = new URL(String(input));
    requests.push(url);
    return reply(url);
  }) as typeof fetch;
  return { fetchFn, requests };
}

const createClient = (fetchFn: typeof fetch) =>
  new TriasClient({ proxyUrl: "https://proxy.test/api/", fetchFn });

const xml = (body: string, headers: Record<string, string> = {}) =>
  new Response(body, { headers: { "Content-Type": "application/xml", ...headers } });

test("a board asks the proxy for the one stop point it names", async () => {
  const proxy = createProxy(() => xml(stopEventsReply("de:08212:37:3:3")));
  const client = createClient(proxy.fetchFn);

  const board = await client.fetchStopEventBoard("de:08212:37", { includeCalls: true, limit: 40 });

  assert.deepEqual(
    proxy.requests.map((url) => [
      url.pathname,
      url.searchParams.get("stop"),
      url.searchParams.get("calls"),
      url.searchParams.get("rows"),
    ]),
    [["/api/stop-events.php", "de:08212:37", "1", "40"]],
  );
  assert.deepEqual(
    board.stopEvents.map(({ stopPointId }) => stopPointId),
    ["de:08212:37"],
  );
});

test("a filtered board asks for its lines, in groups the proxy accepts", async () => {
  const proxy = createProxy(() => xml(stopEventsReply("de:08212:39:1:1")));
  const client = createClient(proxy.fetchFn);
  const lineIds = Array.from({ length: 17 }, (_, index) => `kvv:2100${index}:E:H:s26`);

  await client.fetchStopEventBoard("de:08212:39", { lineIds, eventKind: "arrival" });

  assert.deepEqual(
    proxy.requests.map((url) => [
      url.searchParams.get("lines")?.split(",").length,
      url.searchParams.get("kind"),
    ]),
    [
      [16, "arrival"],
      [1, "arrival"],
    ],
  );
});

test("a reply held in the proxy's cache advances the feed clock by its age", async () => {
  const proxy = createProxy(() => xml(stopEventsReply("de:08212:39:1:1"), { Age: "12" }));
  const client = createClient(proxy.fetchFn);
  const board = await client.fetchStopEventBoard("de:08212:39", { lineIds: ["kvv:21002:E:H:s26"] });
  assert.equal(board.serverTime, "2026-10-17T21:01:58.000Z");
});

const journeyReply = () =>
  xml(
    triasTripInfo(RESPONDED_AT, {
      previous: [
        {
          ref: "de:08212:39:1:1",
          name: "KA Mühlburger Tor",
          departure: { timetabled: "2026-10-17T21:05:00Z" },
        },
      ],
      onward: [
        {
          ref: "de:08212:37:3:3",
          name: "KA Europaplatz",
          arrival: { timetabled: "2026-10-17T21:07:00Z" },
        },
      ],
    }),
  );

const JOURNEY = { journeyRef: "kvv:22305:E:R:s26:1762", operatingDayRef: "2026-10-17" };

test("a journey is asked for by journey and operating day", async () => {
  const proxy = createProxy(journeyReply);
  const client = createClient(proxy.fetchFn);

  await client.fetchTripInfo(JOURNEY);
  await client.fetchTripInfo({ ...JOURNEY, operatingDayRef: "2026-10-18" });

  assert.deepEqual(
    proxy.requests.map((url) => [
      url.pathname,
      url.searchParams.get("journey"),
      url.searchParams.get("day"),
    ]),
    [
      ["/api/trip-info.php", "kvv:22305:E:R:s26:1762", "2026-10-17"],
      ["/api/trip-info.php", "kvv:22305:E:R:s26:1762", "2026-10-18"],
    ],
  );
});

test("a line route is the calls of the journey it is addressed through", async () => {
  const client = createClient(createProxy(journeyReply).fetchFn);
  const route = await client.fetchLineRoute(JOURNEY);
  assert.deepEqual(
    route.map(({ stopPointId }) => stopPointId),
    ["de:08212:39", "de:08212:37"],
  );
});

test("a journey's reading and its route asked at once share one journey request", async () => {
  const proxy = createProxy(journeyReply);
  const client = createClient(proxy.fetchFn);

  const [journey, route] = await Promise.all([
    client.fetchTripInfo(JOURNEY, {
      stopPointId: "de:08212:37",
      timetabledTime: "2026-10-17T21:07:00Z",
    }),
    client.fetchLineRoute(JOURNEY),
  ]);
  await client.fetchTripInfo(JOURNEY);

  // Once settled, the next reading asks again.
  assert.equal(proxy.requests.length, 2);
  assert.equal(journey.calls.length, route.length);
});

/**
 * A feed that dates a journey past midnight by its calls' day, but answers the day as the journey's
 * start: asked for the 18th, it answers the run starting a day later.
 */
const createMidnightProxy = () =>
  createProxy((url) =>
    url.searchParams.get("day") === "2026-10-17"
      ? journeyReply()
      : xml(
          triasTripInfo(RESPONDED_AT, {
            previous: [
              {
                ref: "de:08212:39:1:1",
                name: "KA Mühlburger Tor",
                departure: { timetabled: "2026-10-18T21:05:00Z" },
              },
            ],
          }),
        ),
  );
const PAST_MIDNIGHT_JOURNEY = { ...JOURNEY, operatingDayRef: "2026-10-18" };
const MUEHLBURGER_TOR_CALL = { stopPointId: "de:08212:39", timetabledTime: "2026-10-17T21:05:00Z" };

test("a journey answered on another day is asked for on the day before, once", async () => {
  const proxy = createMidnightProxy();
  const client = createClient(proxy.fetchFn);

  const reading = await client.fetchTripInfo(PAST_MIDNIGHT_JOURNEY, MUEHLBURGER_TOR_CALL);
  // The day that answered is asked first from then on.
  await client.fetchTripInfo(PAST_MIDNIGHT_JOURNEY, MUEHLBURGER_TOR_CALL);

  assert.equal(reading.calls[0].timetabledDepartureTime, "2026-10-17T21:05:00.000Z");
  assert.equal(reading.calls[0].isThisCall, true);
  assert.deepEqual(
    proxy.requests.map((url) => url.searchParams.get("day")),
    ["2026-10-18", "2026-10-17", "2026-10-17"],
  );
});

test("a journey neither its day nor the day before answers with its row's call stays unread", async () => {
  const proxy = createMidnightProxy();
  const client = createClient(proxy.fetchFn);
  const elsewhere = { stopPointId: "de:08212:39", timetabledTime: "2026-10-17T21:35:00Z" };

  await assert.rejects(
    client.fetchTripInfo(PAST_MIDNIGHT_JOURNEY, elsewhere),
    OtherDatedJourneyError,
  );
  assert.deepEqual(
    proxy.requests.map((url) => url.searchParams.get("day")),
    ["2026-10-18", "2026-10-17"],
  );
});

const REFUSED_REPLY = triasReply(
  RESPONDED_AT,
  "<trias:TripInfoResponse><trias:ErrorMessage><trias:Code>ERROR_INVALID_JOURNEY_REF</trias:Code></trias:ErrorMessage></trias:TripInfoResponse>",
);

const destinationArrival = (journeyRef: string, departure: string, arrival: string) =>
  triasStopEvent({
    previous: [
      { ref: "de:08212:74:1:1", name: "KA Augartenstraße", departure: { timetabled: departure } },
    ],
    current: {
      ref: "de:08231:50:2:3",
      name: "Pforzheim Hauptbahnhof",
      arrival: { timetabled: arrival },
    },
    service: { journeyRef },
  });

const destinationArrivalsReply = () =>
  xml(
    triasStopEvents(RESPONDED_AT, [
      destinationArrival(JOURNEY.journeyRef, "2026-10-17T21:05:00Z", "2026-10-17T21:50:00Z"),
      destinationArrival("kvv:22305:E:R:s26:1764", "2026-10-17T21:25:00Z", "2026-10-17T22:10:00Z"),
    ]),
  );

/** A proxy refusing every journey ref, with the destination arrivals `arrivals` answers. */
const createRefusingProxy = (arrivals: () => Response = destinationArrivalsReply) =>
  createProxy((url) => (url.pathname.endsWith("trip-info.php") ? xml(REFUSED_REPLY) : arrivals()));

const REFUSED_JOURNEY = { ...JOURNEY, destinationStopPointId: "de:08231:50" };
const AUGARTENSTRASSE_CALL = { stopPointId: "de:08212:74", timetabledTime: "2026-10-17T21:05:00Z" };

const describeRequest = (url: URL) =>
  url.pathname.endsWith("trip-info.php")
    ? "journey"
    : `${url.searchParams.get("kind")} ${url.searchParams.get("stop")} ${url.searchParams.get("lines")} calls=${url.searchParams.get("calls")} rows=${url.searchParams.get("rows")}`;

test("a journey whose ref the feed refuses is read from its last stop's arrivals", async () => {
  const proxy = createRefusingProxy();
  const client = createClient(proxy.fetchFn);

  const reading = await client.fetchTripInfo(REFUSED_JOURNEY, AUGARTENSTRASSE_CALL);
  // Its line is known refused: the next reading skips the journey request.
  await client.fetchTripInfo(REFUSED_JOURNEY, AUGARTENSTRASSE_CALL);

  assert.deepEqual(
    reading.calls.map(({ stopPointId, isThisCall }) => [stopPointId, isThisCall]),
    [
      ["de:08212:74", true],
      ["de:08231:50", undefined],
    ],
  );
  const arrivals = "arrival de:08231:50 kvv:22305:E:R:s26 calls=1 rows=10";
  assert.deepEqual(proxy.requests.map(describeRequest), ["journey", arrivals, arrivals]);
});

test("journeys of one refused line asked at once share one arrivals board", async () => {
  const proxy = createRefusingProxy();
  const client = createClient(proxy.fetchFn);
  await client.fetchTripInfo(REFUSED_JOURNEY);
  proxy.requests.length = 0;

  const [first, second] = await Promise.all([
    client.fetchTripInfo(REFUSED_JOURNEY),
    client.fetchTripInfo({ ...REFUSED_JOURNEY, journeyRef: "kvv:22305:E:R:s26:1764" }),
  ]);

  assert.equal(proxy.requests.length, 1);
  assert.equal(first.calls[0].timetabledDepartureTime, "2026-10-17T21:05:00.000Z");
  assert.equal(second.calls[0].timetabledDepartureTime, "2026-10-17T21:25:00.000Z");
});

test("a refused line is asked by journey again after a while", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 0 });
  const proxy = createRefusingProxy();
  const client = createClient(proxy.fetchFn);
  await client.fetchTripInfo(REFUSED_JOURNEY);

  t.mock.timers.tick(30 * 60_000);
  await client.fetchTripInfo(REFUSED_JOURNEY);

  assert.deepEqual(
    proxy.requests.map((url) => url.pathname),
    ["/api/trip-info.php", "/api/stop-events.php", "/api/trip-info.php", "/api/stop-events.php"],
  );
});

test("a refused journey its arrivals do not list leaves its line asked by journey", async () => {
  const proxy = createRefusingProxy(() => xml(triasStopEvents(RESPONDED_AT, [])));
  const client = createClient(proxy.fetchFn);

  await assert.rejects(client.fetchTripInfo(REFUSED_JOURNEY), /nicht gefunden/);
  await assert.rejects(client.fetchTripInfo(REFUSED_JOURNEY), /nicht gefunden/);

  assert.deepEqual(
    proxy.requests.map((url) => url.pathname),
    ["/api/trip-info.php", "/api/stop-events.php", "/api/trip-info.php", "/api/stop-events.php"],
  );
});

test("a refused journey without a known last stop stays unread", async () => {
  const client = createClient(createProxy(() => xml(REFUSED_REPLY)).fetchFn);
  await assert.rejects(client.fetchTripInfo(JOURNEY), /nicht gefunden/);
});

test("an unreachable or failing proxy rejects with a TRIAS error", async () => {
  const down = createClient((async () => {
    throw new TypeError("Failed to fetch");
  }) as typeof fetch);
  await assert.rejects(down.searchStops("Europaplatz"), TriasError);
  for (const status of [400, 403, 502]) {
    const failing = createClient(createProxy(() => new Response("{}", { status })).fetchFn);
    await assert.rejects(failing.searchStops("Europaplatz"), new RegExp(`HTTP ${status}`));
  }
});

test("a broken response body is a failed read", async () => {
  const client = createClient(
    createProxy(
      () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.error(new TypeError("connection closed"));
            },
          }),
        ),
    ).fetchFn,
  );
  await assert.rejects(client.searchStops("a"), TriasError);
});

test("a rate-limited client stops asking until numeric or dated Retry-After", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 0 });
  const retries: Record<string, string>[] = [
    { "Retry-After": "120" },
    { "Retry-After": "Sat, 17 Oct 2026 21:03:46 GMT", Date: "Sat, 17 Oct 2026 21:01:46 GMT" },
  ];
  for (const headers of retries) {
    const proxy = createProxy(() => new Response("", { status: 429, headers }));
    const client = createClient(proxy.fetchFn);
    await assert.rejects(client.searchStops("a"), /Anfragelimit/);
    await assert.rejects(client.searchStops("b"), /Anfragelimit/);
    assert.equal(proxy.requests.length, 1);
    t.mock.timers.tick(120_000);
    await assert.rejects(client.searchStops("c"), /Anfragelimit/);
    assert.equal(proxy.requests.length, 2);
  }
});
