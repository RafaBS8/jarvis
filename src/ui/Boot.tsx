import { useEffect, useState } from 'react'
import { useStore } from '../store'
import { HudRings } from './HudRings'

/**
 * The start-up screen: JARVIS's HUD powering up over a Gotham night.
 *
 * Half Iron Man workshop, half Gotham rooftop, about three seconds in total:
 *   1. the gold targeting rings draw themselves in around the centre while
 *      the city skyline rises out of the dark and a searchlight swings up;
 *   2. system checks tick down the left, a power readout climbs on the right;
 *   3. J.A.R.V.I.S. stands in the middle of the rings, lit in gold, and
 *      ONLINE hands over to the live interface.
 *
 * The whole thing keeps the look of its final frame: gold rings, wide and
 * dim behind the logo, with the logo in from early on.
 *
 * Everything moves in CSS (stroke dash, transform, opacity), so the browser
 * runs it on the compositor and the page costs next to nothing while it
 * plays. React only re-renders for the power counter, in coarse 100 ms steps.
 * The timing lives in T below and in the animation delays in index.css
 * (.jb-*); App.tsx waits BOOT_MS before handing over.
 */

/** Stage boundaries in milliseconds from power-on. */
const T = { logo: 700, power: 1900, ready: 2400 }

/** How long App waits for this screen before the live interface appears. */
export const BOOT_MS = 3200

const CHECKS = [
  ['Speech core', 'OK'],
  ['Neural link', 'OK'],
  ['Gotham grid', 'ONLINE'],
  ['Threat matrix', 'CLEAR'],
  ['Voice print', 'VERIFIED'],
]

export function Boot() {
  const phase = useStore((s) => s.phase)
  const [t, setT] = useState(0)

  // One wall-clock timer (not requestAnimationFrame, which stalls in a
  // background tab), ticking in coarse 100 ms steps: the motion itself is
  // CSS, so this only has to decide which beat is showing.
  useEffect(() => {
    if (phase !== 'boot') {
      setT(0)
      return
    }
    const start = Date.now()
    setT(0)
    const id = setInterval(() => setT(Date.now() - start), 100)
    return () => clearInterval(id)
  }, [phase])

  if (phase !== 'boot') return null

  const power = Math.round(Math.min(1, t / T.power) ** 0.7 * 100)
  const showLogo = t >= T.logo
  const locked = t >= T.ready

  return (
    <div className={`boot boot-jb${locked ? ' jb-locked' : ''}`}>
      {/* Gotham behind it all: sky, searchlight, skyline, rain. */}
      <div className="jb-sky" />
      <div className="jb-beam" />
      <div className="jb-city" />
      <div className="jb-rain" />

      {/* JARVIS in front: the targeting rings. */}
      <HudRings className="jb-rings" />

      <div className="jb-checks">
        <div className="jb-head">System diagnostics</div>
        {CHECKS.map(([name, state], i) => (
          <div key={name} className="jb-check" style={{ animationDelay: `${300 + i * 220}ms` }}>
            <span>{name}</span>
            <span className="jb-dots" />
            <span className="jb-state">{state}</span>
          </div>
        ))}
      </div>

      <div className="jb-readout">
        <div className="jb-head">Power</div>
        <div className="jb-power">
          {power}
          <small>%</small>
        </div>
        <div className="jb-bar">
          <span style={{ transform: `scaleX(${power / 100})` }} />
        </div>
        <div className="jb-meta">Sector 07 · Night watch</div>
        <div className="jb-meta">40.7128 N · 74.0060 W</div>
      </div>

      {showLogo && (
        <div className="jb-center">
          <div className="jb-logo">J.A.R.V.I.S.</div>
          {t >= T.ready ? (
            <div className="jb-ready">Online</div>
          ) : (
            <div className="jb-sub">Just a rather very intelligent system</div>
          )}
        </div>
      )}
    </div>
  )
}
