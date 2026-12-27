/**
 * The per-row "⋯" menu of the Mod list opens downwards by default. The list is
 * a scroll container, so a row near its bottom edge pushes the menu past the
 * edge and clips it (the last rows are the common case). Flip the menu above
 * the trigger when it does not fit below and there is more room above; when
 * neither side fits, cap its height to the roomier side.
 */
export type ModRowMenuPlacement = "down" | "up";

export interface ModRowMenuLayout {
  placement: ModRowMenuPlacement;
  /** Height cap when the chosen side is shorter than the menu, otherwise null. */
  maxHeight: number | null;
}

export const resolveModRowMenuLayout = ({
  anchorTop,
  anchorBottom,
  menuHeight,
  boundsTop,
  boundsBottom,
  gap = 2,
}: {
  /** Top of the trigger container (`.tree-row-actions`). */
  anchorTop: number;
  /** Bottom of the trigger container. */
  anchorBottom: number;
  menuHeight: number;
  /** Visible top edge of the clipping container (the Mod list scroll port). */
  boundsTop: number;
  /** Visible bottom edge of the clipping container. */
  boundsBottom: number;
  /** Distance between the trigger and the menu. */
  gap?: number;
}): ModRowMenuLayout => {
  const below = boundsBottom - anchorBottom - gap;
  const above = anchorTop - boundsTop - gap;
  const placement: ModRowMenuPlacement =
    below < menuHeight && above > below ? "up" : "down";
  const available = Math.max(0, placement === "up" ? above : below);
  return {
    placement,
    maxHeight: available < menuHeight ? available : null,
  };
};
