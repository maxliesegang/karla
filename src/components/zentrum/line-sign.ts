import { createLineSign } from "../../data/line-signs";
import type { TransitLine, PtMode } from "../../data/transit-types";

/** The sign one line is read by in this view. */
export type ZentrumLineSignReader = (lineId: string) => TransitLine;

/** Signs of the observed lines, neutral for one not observed. */
export const createZentrumLineSignReader = (
  lines: readonly { id: string; ptMode: PtMode }[],
): ZentrumLineSignReader => {
  const signByLineId = new Map(
    lines.map((line): [string, TransitLine] => [line.id, createLineSign(line.id, line.ptMode)]),
  );
  return (lineId) => signByLineId.get(lineId) ?? createLineSign(lineId, "other");
};
