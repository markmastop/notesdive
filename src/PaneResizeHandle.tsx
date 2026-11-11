import { useRef, useState } from "react";

export function PaneResizeHandle({
  className, label, width, minimum, maximum, direction = 1, resize, reset,
}: {
  className: string;
  label: string;
  width: number;
  minimum: number;
  maximum: number;
  direction?: 1 | -1;
  resize: (width: number) => void;
  reset: () => void;
}) {
  const drag = useRef<{ x: number; width: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const endDrag = () => { drag.current = null; setDragging(false); };

  return <div className={className} role="separator" tabIndex={0}
    aria-label={label} aria-orientation="vertical"
    aria-valuemin={minimum} aria-valuemax={maximum} aria-valuenow={width}
    title="Drag to resize. Use arrow keys to adjust or double-click to reset."
    data-dragging={dragging}
    onDoubleClick={reset}
    onKeyDown={(event) => {
      const next = event.key === "ArrowLeft" ? width - direction * 20 : event.key === "ArrowRight" ? width + direction * 20 : event.key === "Home" ? minimum : event.key === "End" ? maximum : null;
      if (next !== null) { event.preventDefault(); resize(next); }
    }}
    onPointerDown={(event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      event.currentTarget.focus();
      event.currentTarget.setPointerCapture(event.pointerId);
      drag.current = { x: event.clientX, width };
      setDragging(true);
    }}
    onPointerMove={(event) => { if (drag.current) resize(drag.current.width + direction * (event.clientX - drag.current.x)); }}
    onPointerUp={(event) => {
      if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
      endDrag();
    }}
    onPointerCancel={endDrag}
    onLostPointerCapture={endDrag}
  />;
}
