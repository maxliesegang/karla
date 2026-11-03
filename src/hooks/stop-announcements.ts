import { useCallback, useEffect, useState } from "react";
import { appSettings } from "../lib/app-settings";
import { isNewStopAnnouncement, type StopAnnouncement } from "../lib/stop-announcements";
import { useStoredPreference } from "./stored-preference";

/**
 * Speaks a ride's stop announcements with the device's voice, and keeps the screen on meanwhile
 * since hidden pages do not tick; boarding and the Ausstieg also vibrate where the device can. A new
 * announcement waits for the one being said. Browsers hold a voice back until a tap; the next tap
 * repeats it.
 */

const IS_SPEECH_SUPPORTED =
  typeof window !== "undefined" &&
  "speechSynthesis" in window &&
  typeof SpeechSynthesisUtterance !== "undefined";

export type StopAnnouncementsController = {
  status: "unsupported" | "off" | "on" | "refused";
  /** Turns announcements on or off, or resumes refused ones; only from a control the rider pressed. */
  toggle: () => void;
};

type Spoken = { rideId: string; announcement: StopAnnouncement; hasStarted: boolean };

/** What was last said, outliving a remount of the card so it is not said again. */
let lastSpoken: Spoken | undefined;
/** Utterances being said; one the page drops a reference to may be collected mid-sentence. */
const speaking = new Set<SpeechSynthesisUtterance>();

const CUE_VIBRATION_MS = [200, 120, 200];

const cue = (announcement: StopAnnouncement) => {
  if (announcement.vibrates) navigator.vibrate?.(CUE_VIBRATION_MS);
};

function findGermanVoice(): SpeechSynthesisVoice | undefined {
  const voices = window.speechSynthesis.getVoices();
  return (
    voices.find((voice) => voice.lang === "de-DE") ??
    voices.find((voice) => voice.lang.startsWith("de"))
  );
}

function speak(
  text: string,
  {
    isInterrupting = false,
    onStart,
    onRefused,
  }: { isInterrupting?: boolean; onStart?: () => void; onRefused?: () => void } = {},
) {
  const synthesis = window.speechSynthesis;
  if (isInterrupting) synthesis.cancel();
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = "de-DE";
  const voice = findGermanVoice();
  if (voice) utterance.voice = voice;
  utterance.onstart = () => onStart?.();
  utterance.onend = () => speaking.delete(utterance);
  utterance.onerror = (event) => {
    speaking.delete(utterance);
    if (event.error === "not-allowed") onRefused?.();
  };
  speaking.add(utterance);
  synthesis.speak(utterance);
}

export function useStopAnnouncements(
  rideId: string,
  announcement: StopAnnouncement | undefined,
): StopAnnouncementsController {
  const settings = useStoredPreference(appSettings);
  const isOn = IS_SPEECH_SUPPORTED && settings.isAnnouncingStops;
  const [isRefused, setIsRefused] = useState(false);

  // A tap repeats or replaces what is being said; the ride moving on queues behind it.
  const say = useCallback((rideId: string, announcement: StopAnnouncement, isTapped: boolean) => {
    const spoken: Spoken = { rideId, announcement, hasStarted: false };
    lastSpoken = spoken;
    speak(announcement.text, {
      isInterrupting: isTapped,
      onStart: () => {
        spoken.hasStarted = true;
        setIsRefused(false);
      },
      onRefused: () => setIsRefused(true),
    });
  }, []);

  const stage = announcement?.stage;
  const text = announcement?.text;
  const vibrates = announcement?.vibrates ?? false;
  useEffect(() => {
    if (!isOn || stage === undefined || text === undefined) return;
    const previous = lastSpoken?.rideId === rideId ? lastSpoken.announcement : undefined;
    const next = { stage, text, vibrates };
    if (!isNewStopAnnouncement(previous, next)) return;
    cue(next);
    say(rideId, next, false);
  }, [isOn, rideId, stage, text, vibrates, say]);

  useEffect(() => {
    if (!isOn) return;
    const repeatHeldBack = () => {
      if (lastSpoken?.rideId === rideId && !lastSpoken.hasStarted)
        say(rideId, lastSpoken.announcement, true);
    };
    // A touch grants a voice only as it lifts, not as it lands.
    document.addEventListener("pointerup", repeatHeldBack, true);
    document.addEventListener("keydown", repeatHeldBack, true);
    return () => {
      document.removeEventListener("pointerup", repeatHeldBack, true);
      document.removeEventListener("keydown", repeatHeldBack, true);
      window.speechSynthesis.cancel();
      speaking.clear();
    };
  }, [isOn, rideId, say]);

  useEffect(() => {
    if (!isOn || !("wakeLock" in navigator)) return;
    let lock: WakeLockSentinel | undefined;
    let isReleased = false;
    // The browser drops the lock whenever the page hides.
    const acquire = () => {
      if (document.visibilityState !== "visible" || (lock && !lock.released)) return;
      navigator.wakeLock.request("screen").then(
        (sentinel) => {
          if (isReleased) void sentinel.release();
          else lock = sentinel;
        },
        () => {},
      );
    };
    acquire();
    document.addEventListener("visibilitychange", acquire);
    return () => {
      isReleased = true;
      document.removeEventListener("visibilitychange", acquire);
      lock?.release().catch(() => {});
    };
  }, [isOn]);

  const toggle = () => {
    if (isOn && !isRefused) {
      appSettings.write({ ...settings, isAnnouncingStops: false });
      return;
    }
    setIsRefused(false);
    if (!isOn) appSettings.write({ ...settings, isAnnouncingStops: true });
    // Spoken within the tap, which is what lets the browser speak at all; on the platform there is
    // no stop to name yet.
    if (!announcement) {
      speak("Ansagen an.", { isInterrupting: true });
      return;
    }
    cue(announcement);
    say(rideId, announcement, true);
  };

  return {
    status: !IS_SPEECH_SUPPORTED ? "unsupported" : !isOn ? "off" : isRefused ? "refused" : "on",
    toggle,
  };
}
