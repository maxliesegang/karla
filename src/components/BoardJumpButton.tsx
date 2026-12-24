import type { RefObject } from "react";
import { useIsInView } from "../hooks/in-view";
import { scrollIntoView } from "../lib/scroll";

/** About the stop's name and one departure: with that much in view, the board is found. */
const BOARD_IN_VIEW_PX = 200;

/** Stacked, the way from the line diagram down to the stop's departures, until they are in view. */
export function BoardJumpButton({
  boardRef,
  boardKey,
}: {
  boardRef: RefObject<HTMLElement | null>;
  boardKey: string;
}) {
  const isBoardInView = useIsInView(boardRef, {
    elementKey: boardKey,
    insetPx: BOARD_IN_VIEW_PX,
  });
  if (isBoardInView !== false) return null;
  return (
    <button
      type="button"
      className="board-jump"
      aria-label="Zu den Abfahrten springen"
      onClick={() => {
        const board = boardRef.current;
        if (!board) return;
        board.focus({ preventScroll: true });
        scrollIntoView(board);
      }}
    >
      Abfahrten
      <span aria-hidden="true">↓</span>
    </button>
  );
}
