/**
 * German name order: umlauts with their base letter, digits as numbers (`Gleis 2` before `Gleis
 * 10`).
 */
const germanNameCollator = new Intl.Collator("de-DE", { numeric: true });

/** A count of stops as said and shown: `1 Halt`, `3 Halte`. */
export const formatStopCount = (count: number): string =>
  count === 1 ? "1 Halt" : `${count} Halte`;

export const compareGermanNames = (left: string, right: string): number =>
  germanNameCollator.compare(left, right);
