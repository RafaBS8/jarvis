import { useEffect, useMemo, useState } from 'react'
import { useStore } from '../store'
import { HudRings } from './HudRings'
import { CITY_WINDOWS } from './cityWindows'

/**
 * What the boot leaves behind in the live interface: the gold rings stay
 * around the orb, and the city's lit windows lift off the buildings and float
 * among the particles while the city itself fades away.
 *
 * Plain DOM and CSS, not part of the 3D scene: the dots stay pin-sharp (the
 * scene's particles are soft by design), and every move is a CSS transform the
 * browser runs on its own, so React renders this exactly once.
 */

/** When the lights leave the windows, after the interface appears (ms). */
const LIFT_AT = 700

/** Small, fixed pseudo-random numbers, so the layout is the same every time. */
function seeded(seed: number) {
  let s = seed
  return () => (s = (s * 16807) % 2147483647) / 2147483647
}

type Light = {
  /** Where the window is, in % of the screen. */
  x: number
  y: number
  /** How far it travels to its floating spot, in vw / vh. */
  dx: number
  dy: number
  size: number
  opacity: number
  /** Lift-off timing, so they leave one by one rather than all at once. */
  delay: number
  duration: number
  /** The slow drift once it is up. */
  driftX: number
  driftY: number
  driftS: number
}

/** The city strip's height, in vh. Matches .jb-city on the boot screen. */
const CITY_VH = 30

function makeLights(): Light[] {
  const rnd = seeded(7)
  return CITY_WINDOWS.map(([wx, wy, wo]) => {
    const x = (wx / 1440) * 100
    const y = 100 - CITY_VH + (wy / 260) * CITY_VH
    // Anywhere on screen above the bottom strip, kept off the very edges.
    const tx = 3 + rnd() * 94
    const ty = 6 + rnd() * 70
    return {
      x,
      y,
      dx: tx - x,
      dy: ty - y,
      size: 3 + rnd() * 2.5,
      opacity: Math.min(1, 0.6 + wo * 0.8),
      delay: rnd() * 1400,
      duration: 2400 + rnd() * 1800,
      driftX: (rnd() - 0.5) * 3,
      driftY: (rnd() - 0.5) * 4,
      driftS: 7 + rnd() * 8,
    }
  })
}

export function GothamHud() {
  const phase = useStore((s) => s.phase)
  const live = phase !== 'offline' && phase !== 'boot'
  const [lifted, setLifted] = useState(false)
  const lights = useMemo(makeLights, [])

  useEffect(() => {
    if (!live || lifted) return
    const id = setTimeout(() => setLifted(true), LIFT_AT)
    return () => clearTimeout(id)
  }, [live, lifted])

  if (!live) return null

  return (
    <div className={`gotham-hud gh-${phase}${lifted ? ' gh-lifted' : ''}`} aria-hidden="true">
      <HudRings className="gh-rings" />
      <div className="gh-city" />
      {lights.map((l, i) => (
        <div
          key={i}
          className="gh-light"
          style={
            {
              left: `${l.x}%`,
              top: `${l.y}%`,
              '--dx': `${l.dx}vw`,
              '--dy': `${l.dy}vh`,
              '--size': `${l.size}px`,
              '--o': l.opacity,
              '--delay': `${l.delay}ms`,
              '--dur': `${l.duration}ms`,
              '--drift-x': `${l.driftX}vw`,
              '--drift-y': `${l.driftY}vh`,
              '--drift-s': `${l.driftS}s`,
            } as React.CSSProperties
          }
        >
          <span />
        </div>
      ))}
    </div>
  )
}
