import { memo, useCallback } from "react";
import DraftTextarea from "./DraftTextarea";

// One Daily Ad Spend box (Phase 1 speed work, 28 Dec 2026).
//
// The text lives in DraftTextarea while typing, so a letter only redraws this
// box. The value goes up to the page's adSpendDraft on a pause, on blur, or
// when the box is removed (rotation), exactly as before; the Save button still
// saves the whole week in one go, so nothing about saving changed.
//
// memo + a stable onCommitCell means a redraw of the page only redraws the
// boxes whose own value changed, not all ~196 of them.

type Props = {
  cellKey: string;
  value: string;
  onCommitCell: (cellKey: string, value: string) => void;
  className: string;
};

function AdSpendCellInner({ cellKey, value, onCommitCell, className }: Props) {
  const onCommit = useCallback((next: string) => onCommitCell(cellKey, next), [onCommitCell, cellKey]);
  return (
    <DraftTextarea as="input"
      type="number" min="0" placeholder="0"
      value={value}
      onCommit={onCommit}
      className={className}
    />
  );
}

export const AdSpendCell = memo(AdSpendCellInner);
