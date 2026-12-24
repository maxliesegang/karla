import assert from "node:assert/strict";
import test, { afterEach, beforeEach, mock } from "node:test";
import { renderHook } from "./support/render-hook.ts";
import { useKeyedLoad, type KeyedLoadOptions } from "../src/hooks/keyed-load.ts";

const { act } = await import("react");

const REFRESH_MS = 20;
const TICK_MS = 5;

/** Passes mocked time in ticks, so each load settles and schedules the next before time moves on. */
const wait = async (ms: number) => {
  await act(async () => mock.timers.tick(0));
  for (let passed = 0; passed < ms; passed += TICK_MS)
    await act(async () => mock.timers.tick(TICK_MS));
};

const setVisibility = (state: "visible" | "hidden") =>
  Object.defineProperty(document, "visibilityState", { value: state, configurable: true });

beforeEach(() => mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 }));
afterEach(() => {
  mock.timers.reset();
  setVisibility("visible");
});

type Props = {
  key: string | null;
  load: (key: string, isEntryRead: boolean, isReload: boolean) => Promise<string>;
  options?: KeyedLoadOptions<string>;
};
const render = (props: Props) =>
  renderHook((p: Props) => useKeyedLoad(p.key, p.load, p.options), props);

/** A load that answers with its key and counts how often it was asked. */
function countingLoad() {
  const calls: string[] = [];
  const load = async (key: string) => {
    calls.push(key);
    return `value:${key}`;
  };
  return { calls, load };
}

test("nothing is loaded without a key", async () => {
  const { calls, load } = countingLoad();
  const loaded = await render({ key: null, load });
  await wait(REFRESH_MS);
  assert.equal(loaded.current, null);
  assert.deepEqual(calls, []);
  await loaded.unmount();
});

test("a key reads null until its load answers, and never shows another key's value", async () => {
  const { load } = countingLoad();
  const loaded = await render({ key: "a", load });
  await wait(0);
  assert.equal(loaded.current, "value:a");

  let answerB!: (value: string) => void;
  const slowB = (key: string) =>
    key === "b" ? new Promise<string>((resolve) => (answerB = resolve)) : load(key);
  await loaded.rerender({ key: "b", load: slowB });
  assert.equal(loaded.current, null);
  await act(async () => answerB("value:b"));
  assert.equal(loaded.current, "value:b");
  await loaded.unmount();
});

test("an answer for a key that is no longer asked for is dropped", async () => {
  let answerA!: (value: string) => void;
  const load = (key: string) =>
    key === "a" ? new Promise<string>((resolve) => (answerA = resolve)) : Promise.resolve("b");
  const loaded = await render({ key: "a", load });
  await loaded.rerender({ key: "b", load });
  await wait(0);
  await act(async () => answerA("a"));
  assert.equal(loaded.current, "b");
  await loaded.unmount();
});

test("refreshes on its cadence, and stops when unmounted", async () => {
  const { calls, load } = countingLoad();
  const loaded = await render({ key: "a", load, options: { refreshMs: REFRESH_MS } });
  await wait(REFRESH_MS * 5);
  assert.equal(calls.length, 6);

  await loaded.unmount();
  await wait(REFRESH_MS * 3);
  assert.equal(calls.length, 6);
});

test("a hidden page stops polling, and coming back reads at once", async () => {
  const { calls, load } = countingLoad();
  setVisibility("hidden");
  const loaded = await render({ key: "a", load, options: { refreshMs: REFRESH_MS } });
  await wait(REFRESH_MS * 4);
  // The entry read still happens; nothing is scheduled after it.
  assert.equal(calls.length, 1);

  setVisibility("visible");
  await act(async () => window.dispatchEvent(new Event("visibilitychange")));
  await wait(0);
  assert.equal(calls.length, 2);
  await loaded.unmount();
});

test("failures back off, and a success restores the cadence", async () => {
  let failing = true;
  const calls: number[] = [];
  const load = async () => {
    calls.push(Date.now());
    if (failing) throw new Error("offline");
    return "ok";
  };
  const loaded = await render({ key: "a", load, options: { refreshMs: REFRESH_MS } });
  await wait(REFRESH_MS * 10);
  assert.deepEqual(calls, [0, 20, 80]);
  assert.equal(loaded.current, undefined);

  failing = false;
  await wait(REFRESH_MS * 5);
  assert.equal(loaded.current, "ok");
  assert.deepEqual(calls.slice(3), [260, 280, 300]);
  await loaded.unmount();
});

test("a resolved failure counts as a failure", async () => {
  const calls: number[] = [];
  const load = async () => {
    calls.push(Date.now());
    return "unavailable";
  };
  const loaded = await render({
    key: "a",
    load,
    options: {
      refreshMs: REFRESH_MS,
      getFailureKind: (value) => (value === "unavailable" ? "unavailable" : undefined),
    },
  });
  await wait(REFRESH_MS * 10);
  // The answer is still shown; only the cadence slows.
  assert.equal(loaded.current, "unavailable");
  assert.deepEqual(calls, [0, 40, 120]);
  await loaded.unmount();
});

test("bumping the reload nonce reads again and keeps the last answer meanwhile", async () => {
  let answer!: (value: string) => void;
  let reads = 0;
  const load = () => {
    reads += 1;
    return reads === 1 ? Promise.resolve("first") : new Promise<string>((r) => (answer = r));
  };
  const loaded = await render({ key: "a", load, options: { reloadNonce: 0 } });
  await wait(0);
  assert.equal(loaded.current, "first");

  await loaded.rerender({ key: "a", load, options: { reloadNonce: 1 } });
  assert.equal(reads, 2);
  assert.equal(loaded.current, "first");
  await act(async () => answer("second"));
  assert.equal(loaded.current, "second");
  await loaded.unmount();
});

test("a new load under the same key is used from the next refresh, without restarting", async () => {
  const first = countingLoad();
  const second = countingLoad();
  const loaded = await render({ key: "a", load: first.load, options: { refreshMs: REFRESH_MS } });
  await wait(0);
  await loaded.rerender({ key: "a", load: second.load, options: { refreshMs: REFRESH_MS } });
  assert.equal(first.calls.length, 1);
  assert.equal(second.calls.length, 0);
  await wait(REFRESH_MS * 2);
  assert.equal(first.calls.length, 1);
  assert.equal(second.calls.length, 2);
  await loaded.unmount();
});

test("only a mounted caller's first read is its entry read", async () => {
  const entries: boolean[] = [];
  const load = async (key: string, isEntryRead: boolean) => {
    entries.push(isEntryRead);
    return key;
  };
  const loaded = await render({ key: "a", load });
  await loaded.rerender({ key: "b", load });
  await wait(0);
  assert.deepEqual(entries, [true, false]);
  await loaded.unmount();
});

test("only the first read after the reload nonce moves is a reload", async () => {
  const reloads: boolean[] = [];
  const load = async (key: string, _isEntryRead: boolean, isReload: boolean) => {
    reloads.push(isReload);
    return key;
  };
  const loaded = await render({
    key: "a",
    load,
    options: { refreshMs: REFRESH_MS, reloadNonce: 0 },
  });
  await loaded.rerender({ key: "a", load, options: { refreshMs: REFRESH_MS, reloadNonce: 1 } });
  await wait(REFRESH_MS * 2);
  await loaded.unmount();
  assert.deepEqual(reloads, [false, true, false, false]);
});
