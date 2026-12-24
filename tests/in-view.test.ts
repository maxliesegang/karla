import assert from "node:assert/strict";
import test from "node:test";
import { renderHook } from "./support/render-hook.ts";

const { act } = await import("react");
const { useIsInView } = await import("../src/hooks/in-view.ts");

type Callback = (entries: { isIntersecting: boolean }[]) => void;
const observers: { callback: Callback; observed: unknown[]; isConnected: boolean }[] = [];
globalThis.IntersectionObserver = class {
  readonly record;
  constructor(callback: Callback) {
    this.record = { callback, observed: [] as unknown[], isConnected: true };
    observers.push(this.record);
  }
  observe(element: unknown) {
    this.record.observed.push(element);
  }
  disconnect() {
    this.record.isConnected = false;
  }
} as unknown as typeof IntersectionObserver;

test("an element is in view as last observed, and unmeasured again under another key", async () => {
  const ref = { current: document.createElement("div") };
  const hook = await renderHook(
    (elementKey: string) => useIsInView(ref, { elementKey, insetPx: 200 }),
    "stop:a" as string,
  );
  assert.equal(hook.current, undefined);
  await act(async () =>
    observers[0].callback([{ isIntersecting: true }, { isIntersecting: false }]),
  );
  assert.equal(hook.current, false);

  ref.current = document.createElement("div");
  await hook.rerender("stop:b");
  assert.equal(observers[0].isConnected, false);
  assert.deepEqual(observers[1].observed, [ref.current]);
  assert.equal(hook.current, undefined);
});
