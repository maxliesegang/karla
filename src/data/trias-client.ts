/** Reads the TRIAS interface through KARLA's proxy (`proxy/README.md`). */
import {
  getDatedJourneyId,
  joinStopEventBoards,
  type DatedJourneyRef,
  type DatedJourneyRequest,
  type FeedStopEventBoard,
  type FeedStopEventBoardOptions,
  type Feed,
  type FeedTripInfo,
  type RowCallRef,
} from "./feed";
import {
  OtherDatedJourneyError,
  RefusedJourneyRefError,
  TriasError,
  describeStopEventBoard,
  parseTriasLocations,
  parseTriasStopEvents,
  parseTriasTripInfo,
  readTripInfoFromArrivals,
  readLineRef,
} from "./trias-parsers";
import { ReadingCache } from "./reading-cache";
import { SharedRequests } from "./request-sharing";
import type { Bounds } from "./network-scope";

const DEFAULT_TIMEOUT_MS = 20_000;
const DEFAULT_STOP_EVENT_LIMIT = 20;
/** The most line refs, and rows, one proxy request takes (`proxy/public/api/stop-events.php`). */
const PROXY_LINE_LIMIT = 16;
const PROXY_ROW_LIMIT = 60;
/**
 * Arrivals read at a refused journey's destination: about three hours of its line direction, each
 * row with all its calls.
 */
const DESTINATION_ARRIVAL_LIMIT = 10;
/** How long a line direction found refused skips the journey request before trying it again. */
const REFUSED_LINE_REF_RETRY_MS = 30 * 60_000;
/** Dated journeys whose day before answered, kept past any journey's length. */
const ANSWERING_DAY_CAPACITY = 512;
const ANSWERING_DAY_MAX_AGE_MS = 6 * 60 * 60_000;
const DAY_MS = 24 * 60 * 60_000;

export type TriasClientOptions = {
  /** The proxy's `api/` directory, absolute or relative to the page. */
  proxyUrl: string;
  timeoutMs?: number;
  fetchFn?: typeof fetch;
};

export class TriasClient implements Feed {
  private readonly proxyUrl: URL;
  private readonly timeoutMs: number;
  private readonly fetchFn: typeof fetch;
  private rateLimitedUntil = 0;
  private readonly tripInfoRequests = new SharedRequests<{ body: string; ageMs: number }>();
  private readonly destinationArrivalRequests = new SharedRequests<FeedStopEventBoard>();
  /**
   * Line directions whose journey refs the feed refuses (`RefusedJourneyRefError`), until when their
   * journeys go to their destination's arrivals directly.
   */
  private readonly refusedLineRefsUntil = new Map<string, number>();
  /** The `OperatingDayRef` a dated journey's trip info answers on, where it is not its own. */
  private readonly answeringDays = new ReadingCache<string>(
    ANSWERING_DAY_CAPACITY,
    ANSWERING_DAY_MAX_AGE_MS,
  );

  constructor(options: TriasClientOptions) {
    this.proxyUrl = new URL(options.proxyUrl, globalThis.location?.href ?? "http://localhost/");
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.fetchFn = options.fetchFn ?? globalThis.fetch.bind(globalThis);
  }

  /** A line filter longer than the proxy takes is asked in groups, and the answers joined. */
  async fetchStopEventBoard(
    stopPointId: string,
    { limit = DEFAULT_STOP_EVENT_LIMIT, ...options }: FeedStopEventBoardOptions = {},
  ): Promise<FeedStopEventBoard> {
    const lineGroups = options.lineIds?.length
      ? chunk(options.lineIds, PROXY_LINE_LIMIT)
      : [undefined];
    const boards = await Promise.all(
      lineGroups.map((lineIds) =>
        this.fetchStopEvents(stopPointId, { ...options, limit, lineIds }),
      ),
    );
    return joinStopEventBoards(boards, limit);
  }

  async fetchTripInfo(journey: DatedJourneyRequest, rowCall?: RowCallRef) {
    const destinationArrivals = getDestinationArrivals(journey);
    if (destinationArrivals && this.isRefusedLineRef(destinationArrivals.lineRef)) {
      return this.fetchTripInfoFromArrivals(journey, destinationArrivals, rowCall);
    }
    try {
      return await this.fetchTripInfoByRef(journey, rowCall);
    } catch (error) {
      if (!(error instanceof RefusedJourneyRefError) || !destinationArrivals) throw error;
      const tripInfo = await this.fetchTripInfoFromArrivals(journey, destinationArrivals, rowCall);
      // A line's refs are refused all alike: once its arrivals answered for one, the next readings
      // go there directly, until the journey request is tried again.
      this.refusedLineRefsUntil.set(
        destinationArrivals.lineRef,
        Date.now() + REFUSED_LINE_REF_RETRY_MS,
      );
      return tripInfo;
    }
  }

  /**
   * Boards date a journey past midnight by its call's day; the trip info reads the day as its
   * start's. An answer without the row's call is asked for once on the day before.
   */
  private async fetchTripInfoByRef(
    journey: DatedJourneyRef,
    rowCall: RowCallRef | undefined,
  ): Promise<FeedTripInfo> {
    const key = getDatedJourneyId(journey);
    const answeringDay = this.answeringDays.get(key);
    if (answeringDay) {
      return this.fetchTripInfoOnDay({ ...journey, operatingDayRef: answeringDay }, rowCall);
    }
    try {
      return await this.fetchTripInfoOnDay(journey, rowCall);
    } catch (error) {
      if (!(error instanceof OtherDatedJourneyError)) throw error;
      const dayBefore = getDayBefore(journey.operatingDayRef);
      const tripInfo = await this.fetchTripInfoOnDay(
        { ...journey, operatingDayRef: dayBefore },
        rowCall,
      );
      this.answeringDays.set(key, dayBefore);
      return tripInfo;
    }
  }

  private async fetchTripInfoOnDay(
    journey: DatedJourneyRef,
    rowCall: RowCallRef | undefined,
  ): Promise<FeedTripInfo> {
    const parameters = { journey: journey.journeyRef, day: journey.operatingDayRef };
    // A dated journey's reading and its direction's route ask at once; one request answers both.
    // The reply is shared, not the parse: each row marks its own call.
    const key = getDatedJourneyId(journey);
    const { body, ageMs } = await (this.tripInfoRequests.find(key) ??
      this.tripInfoRequests.share(key, () =>
        this.request(`Fahrt ${journey.journeyRef}`, "trip-info.php", parameters),
      ));
    const tripInfo = parseTriasTripInfo(body, journey, rowCall);
    return { ...tripInfo, serverTime: advance(tripInfo.serverTime, ageMs) };
  }

  private isRefusedLineRef(lineRef: string): boolean {
    const until = this.refusedLineRefsUntil.get(lineRef);
    if (until === undefined) return false;
    if (Date.now() < until) return true;
    this.refusedLineRefsUntil.delete(lineRef);
    return false;
  }

  /**
   * A refused journey read from its destination's arrivals, filtered to its line direction. Every
   * journey of the line asked at once shares the one board; each reading copies its calls.
   */
  private async fetchTripInfoFromArrivals(
    journey: DatedJourneyRef,
    { stopPointId, lineRef }: DestinationArrivals,
    rowCall: RowCallRef | undefined,
  ): Promise<FeedTripInfo> {
    const key = `${stopPointId} ${lineRef}`;
    const board = await (this.destinationArrivalRequests.find(key) ??
      this.destinationArrivalRequests.share(key, () =>
        this.fetchStopEvents(stopPointId, {
          limit: DESTINATION_ARRIVAL_LIMIT,
          includeCalls: true,
          lineIds: [lineRef],
          eventKind: "arrival",
        }),
      ));
    return readTripInfoFromArrivals(board, journey, rowCall);
  }

  /**
   * The dated journey's calls: a direction's route is what its dated journeys call at
   * (`docs/trias-api.md`).
   */
  async fetchLineRoute(journey: DatedJourneyRequest) {
    return (await this.fetchTripInfo(journey)).calls;
  }

  async searchStops(query: string) {
    const { body } = await this.request("Haltestellensuche", "locations.php", { q: query });
    return parseTriasLocations(body);
  }

  async locateStops({ south, west, north, east }: Bounds) {
    const { body } = await this.request("Haltestellen in der Nähe", "locations.php", {
      box: [south, west, north, east].join(","),
    });
    return parseTriasLocations(body);
  }

  private async fetchStopEvents(
    stopId: string,
    {
      limit = DEFAULT_STOP_EVENT_LIMIT,
      includeCalls,
      lineIds,
      eventKind,
    }: FeedStopEventBoardOptions,
  ): Promise<FeedStopEventBoard> {
    const description = describeStopEventBoard(stopId, eventKind);
    const { body, ageMs } = await this.request(description, "stop-events.php", {
      stop: stopId,
      rows: String(Math.min(limit, PROXY_ROW_LIMIT)),
      calls: includeCalls ? "1" : "0",
      ...(eventKind === "arrival" ? { kind: "arrival" } : {}),
      ...(lineIds?.length ? { lines: lineIds.join(",") } : {}),
    });
    const board = parseTriasStopEvents(body, stopId, eventKind);
    return { ...board, serverTime: advance(board.serverTime, ageMs) };
  }

  /** One GET to the proxy, with how long the proxy had cached the reply (`Age`). */
  private async request(
    requestDescription: string,
    endpoint: string,
    parameters: Record<string, string>,
  ): Promise<{ body: string; ageMs: number }> {
    if (Date.now() < this.rateLimitedUntil) throw new TriasError(RATE_LIMIT_MESSAGE);
    const url = new URL(endpoint, this.proxyUrl);
    url.search = new URLSearchParams(parameters).toString();
    let response: Response;
    try {
      response = await this.fetchFn(url, { signal: AbortSignal.timeout(this.timeoutMs) });
    } catch (error) {
      throw new TriasError(`${requestDescription} konnte nicht geladen werden`, {
        cause: error,
      });
    }
    if (response.status === 429) {
      // Paused until the proxy's `Retry-After`, so a rate-limited client stops asking.
      this.rateLimitedUntil = Math.max(this.rateLimitedUntil, getRetryAt(response));
      throw new TriasError(RATE_LIMIT_MESSAGE);
    }
    if (!response.ok) throw new TriasError(`${requestDescription}: HTTP ${response.status}`);
    let body: string;
    try {
      body = await response.text();
    } catch (cause) {
      throw new TriasError(`${requestDescription} konnte nicht geladen werden`, { cause });
    }
    const ageSeconds = Number(response.headers.get("Age"));
    return {
      body,
      ageMs: Number.isFinite(ageSeconds) && ageSeconds > 0 ? ageSeconds * 1_000 : 0,
    };
  }
}

/** Where a refused journey is read instead: its line direction's arrivals at its destination. */
type DestinationArrivals = { stopPointId: string; lineRef: string };

function getDestinationArrivals({
  journeyRef,
  destinationStopPointId,
}: DatedJourneyRequest): DestinationArrivals | undefined {
  const lineRef = readLineRef(journeyRef);
  return destinationStopPointId && lineRef
    ? { stopPointId: destinationStopPointId, lineRef }
    : undefined;
}

const RATE_LIMIT_MESSAGE = "TRIAS-Anfragelimit erreicht; erneuter Versuch später";

/** The provider's clock reading advanced by the reply's time in the proxy's cache. */
const advance = (serverTime: string, ageMs: number): string =>
  ageMs > 0 ? new Date(Date.parse(serverTime) + ageMs).toISOString() : serverTime;

const getDayBefore = (operatingDayRef: string): string =>
  new Date(Date.parse(`${operatingDayRef}T00:00:00Z`) - DAY_MS).toISOString().slice(0, 10);

function chunk<T>(values: readonly T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let index = 0; index < values.length; index += size) {
    chunks.push(values.slice(index, index + size));
  }
  return chunks;
}

function getRetryAt(response: Response): number {
  const retryAfter = response.headers.get("Retry-After");
  const seconds = retryAfter === null ? Number.NaN : Number(retryAfter);
  if (Number.isFinite(seconds) && seconds >= 0) return Date.now() + seconds * 1_000;
  const retryDate = Date.parse(retryAfter ?? "");
  const serverDate = Date.parse(response.headers.get("Date") ?? "");
  if (Number.isFinite(retryDate)) {
    return Number.isFinite(serverDate)
      ? Date.now() + Math.max(0, retryDate - serverDate)
      : Math.max(Date.now(), retryDate);
  }
  return Date.now() + 60_000;
}
