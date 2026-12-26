"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";

/** Use native touch/keyboard scrolling. Only offer arrows if columns are off screen. */
export function RoundScores({ children }: { children: ReactNode }) {
  const scroll = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ left: false, right: false });
  useEffect(() => {
    const area = scroll.current!;
    function measure() {
      const left = area.scrollLeft > 1;
      const right = area.scrollLeft + area.clientWidth < area.scrollWidth - 1;
      setEdges((previous) =>
        previous.left === left && previous.right === right
          ? previous
          : { left, right },
      );
    }
    const observer = new ResizeObserver(measure);
    observer.observe(area);
    observer.observe(area.querySelector("table")!);
    area.addEventListener("scroll", measure);
    return () => {
      observer.disconnect();
      area.removeEventListener("scroll", measure);
    };
  }, []);
  function reveal(next: boolean) {
    if (next ? !edges.right : !edges.left) return;
    const area = scroll.current!;
    const [round, ...players] = Array.from(
      area.querySelectorAll("thead th"),
      (th) => th.getBoundingClientRect(),
    );
    const edge = area.getBoundingClientRect().right;
    const hidden = next
      ? players.find((p) => p.right > edge + 1)
      : players.reverse().find((p) => p.left < round.right - 1);
    if (hidden) area.scrollLeft += hidden.left - round.right;
  }
  const overflow = edges.left || edges.right;
  return (
    <>
      {overflow && (
        <div className="round-columns">
          <button
            type="button"
            aria-label="Previous player column"
            aria-disabled={!edges.left}
            onClick={() => reveal(false)}
          >
            ←
          </button>
          <span>More players</span>
          <button
            type="button"
            aria-label="Next player column"
            aria-disabled={!edges.right}
            onClick={() => reveal(true)}
          >
            →
          </button>
        </div>
      )}
      <div
        className="table-scroll"
        ref={scroll}
        role="region"
        aria-label="Scores by round"
        tabIndex={overflow ? 0 : undefined}
      >
        <table className="round-table">{children}</table>
      </div>
    </>
  );
}
