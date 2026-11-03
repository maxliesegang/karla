import assert from "node:assert/strict";
import test from "node:test";
import { flush, renderHook } from "./support/render-hook.ts";

/** A voice that records what it was asked to say, and can refuse as browsers do before a tap. */
const spoken: string[] = [];
let isRefusing = false;
let cancelCount = 0;
class FakeUtterance {
  lang = "";
  voice?: unknown;
  onstart?: () => void;
  onerror?: (event: { error: string }) => void;
  readonly text: string;
  constructor(text: string) {
    this.text = text;
  }
}
Object.assign(window, {
  SpeechSynthesisUtterance: FakeUtterance,
  speechSynthesis: {
    getVoices: () => [{ lang: "de-DE" }],
    cancel: () => {
      cancelCount += 1;
    },
    speak: (utterance: FakeUtterance) => {
      if (isRefusing) return utterance.onerror?.({ error: "not-allowed" });
      spoken.push(utterance.text);
      utterance.onstart?.();
    },
  },
});
Object.assign(globalThis, { SpeechSynthesisUtterance: FakeUtterance });

const { act } = await import("react");
const { appSettings, DEFAULT_APP_SETTINGS } = await import("../src/lib/app-settings.ts");
const { useStopAnnouncements } = await import("../src/hooks/stop-announcements.ts");

const herrenstrasse = { stage: 2, text: "Nächster Halt: Herrenstraße.", vibrates: false };
const marktplatz = {
  stage: 4,
  text: "Nächster Halt: Marktplatz. Dein Ausstieg.",
  vibrates: true,
};
const vibrations: unknown[] = [];
Object.assign(navigator, { vibrate: (pattern: unknown) => vibrations.push(pattern) });
type Props = { rideId: string; announcement?: typeof herrenstrasse };
const render = (props: Props) =>
  renderHook((p: Props) => useStopAnnouncements(p.rideId, p.announcement), props);

test.beforeEach(() => {
  spoken.length = 0;
  vibrations.length = 0;
  isRefusing = false;
  appSettings.write(DEFAULT_APP_SETTINGS);
});

test("stays silent until the rider turns it on, then says the current stop at once", async () => {
  const hook = await render({ rideId: "ride-1", announcement: herrenstrasse });
  assert.equal(hook.current.status, "off");
  assert.deepEqual(spoken, []);

  await act(async () => hook.current.toggle());
  assert.equal(hook.current.status, "on");
  assert.deepEqual(spoken, [herrenstrasse.text]);
  assert.equal(appSettings.read().isAnnouncingStops, true);
  await hook.unmount();
});

test("says each stop once as the ride moves on, and stops speaking when turned off", async () => {
  appSettings.write({ ...DEFAULT_APP_SETTINGS, isAnnouncingStops: true });
  const hook = await render({ rideId: "ride-2", announcement: herrenstrasse });
  await hook.rerender({ rideId: "ride-2", announcement: marktplatz });
  await hook.rerender({ rideId: "ride-2", announcement: herrenstrasse });
  await hook.rerender({ rideId: "ride-2", announcement: marktplatz });
  assert.deepEqual(spoken, [herrenstrasse.text, marktplatz.text]);

  const cancelsBefore = cancelCount;
  await act(async () => hook.current.toggle());
  assert.equal(hook.current.status, "off");
  assert.ok(cancelCount > cancelsBefore);
  await hook.unmount();
});

test("a voice the browser refused is repeated on the next tap", async () => {
  appSettings.write({ ...DEFAULT_APP_SETTINGS, isAnnouncingStops: true });
  isRefusing = true;
  const hook = await render({ rideId: "ride-3", announcement: herrenstrasse });
  await flush();
  assert.equal(hook.current.status, "refused");

  isRefusing = false;
  await act(async () => {
    document.dispatchEvent(new Event("pointerdown"));
  });
  assert.deepEqual(spoken, [herrenstrasse.text]);
  assert.equal(hook.current.status, "on");
  await hook.unmount();
});

test("on the platform, turning it on confirms in words and waits for the ride to start", async () => {
  const hook = await render({ rideId: "ride-4" });
  await act(async () => hook.current.toggle());
  assert.deepEqual(spoken, ["Ansagen an."]);

  await hook.rerender({ rideId: "ride-4", announcement: herrenstrasse });
  assert.deepEqual(spoken, ["Ansagen an.", herrenstrasse.text]);
  await hook.unmount();
});

test("the Ausstieg also vibrates, once, even when the voice is repeated on a tap", async () => {
  appSettings.write({ ...DEFAULT_APP_SETTINGS, isAnnouncingStops: true });
  const hook = await render({ rideId: "ride-5", announcement: herrenstrasse });
  assert.equal(vibrations.length, 0);

  isRefusing = true;
  await hook.rerender({ rideId: "ride-5", announcement: marktplatz });
  assert.equal(vibrations.length, 1);
  isRefusing = false;
  await act(async () => {
    document.dispatchEvent(new Event("pointerdown"));
  });
  assert.deepEqual(spoken, [herrenstrasse.text, marktplatz.text]);
  assert.equal(vibrations.length, 1);
  await hook.unmount();
});

test("the ride moving on waits for the sentence being said instead of cutting it off", async () => {
  appSettings.write({ ...DEFAULT_APP_SETTINGS, isAnnouncingStops: true });
  const hook = await render({ rideId: "ride-queue", announcement: herrenstrasse });
  const cancelsBefore = cancelCount;
  await hook.rerender({ rideId: "ride-queue", announcement: marktplatz });
  assert.equal(cancelCount, cancelsBefore);
  assert.deepEqual(spoken, [herrenstrasse.text, marktplatz.text]);
  await hook.unmount();
});

test("a remounted card does not say again what it already said", async () => {
  appSettings.write({ ...DEFAULT_APP_SETTINGS, isAnnouncingStops: true });
  const first = await render({ rideId: "ride-remount", announcement: herrenstrasse });
  await first.unmount();
  const second = await render({ rideId: "ride-remount", announcement: herrenstrasse });
  assert.deepEqual(spoken, [herrenstrasse.text]);
  await second.unmount();
});
