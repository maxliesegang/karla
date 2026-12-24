import assert from "node:assert/strict";
import test from "node:test";
import "./support/render-hook.ts";
import "./support/register-tsx.ts";

const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { StopNotFoundView } = await import("../src/components/StopNotFoundView.tsx");

test("an unknown stop offers the search, a failed read the retry", async () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  const render = (isFailed: boolean) =>
    act(async () => root.render(createElement(StopNotFoundView, { isFailed, onRetry() {} })));
  try {
    await render(false);
    assert.ok(container.querySelector(".stop-search input"));
    await render(true);
    assert.equal(container.querySelector(".stop-search input"), null);
    assert.match(container.textContent ?? "", /Erneut versuchen/);
  } finally {
    await act(async () => root.unmount());
  }
});
