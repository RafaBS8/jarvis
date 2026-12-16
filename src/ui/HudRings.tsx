/**
 * JARVIS's gold targeting rings. Drawn by the boot screen, and then kept around
 * the orb in the live interface so the two read as one piece. All motion is
 * CSS (see .hud-rings in index.css), so they cost next to nothing.
 */

/** Tick marks around the outer ring: every 6 degrees, longer every 30. */
const TICKS = Array.from({ length: 60 }, (_, i) => i * 6)

export function HudRings({ className = '' }: { className?: string }) {
  return (
    <svg className={`hud-rings ${className}`} viewBox="-200 -200 400 400" aria-hidden="true">
      <circle className="jb-r jb-r1" r="182" pathLength="100" />
      <g className="jb-ticks">
        {TICKS.map((a) => (
          <line
            key={a}
            x1="0"
            y1={a % 30 === 0 ? -168 : -175}
            x2="0"
            y2="-182"
            transform={`rotate(${a})`}
          />
        ))}
      </g>
      <circle className="jb-r jb-r2" r="150" pathLength="100" />
      <g className="jb-spin">
        <circle className="jb-arc jb-arc1" r="132" pathLength="100" />
        <circle className="jb-arc jb-arc2" r="132" pathLength="100" />
      </g>
      <g className="jb-spin-rev">
        <circle className="jb-arc jb-arc3" r="112" pathLength="100" />
      </g>
      <circle className="jb-r jb-r3" r="92" pathLength="100" />
    </svg>
  )
}
