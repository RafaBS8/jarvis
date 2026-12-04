import { useEffect, useState } from 'react'
import { useStore } from '../store'

/**
 * The start-up screen, in the style of an 8-bit arcade cabinet powering on.
 *
 * Three quick beats, about three seconds in total:
 *   1. a ROM check: a few lines of system text appear one by one;
 *   2. the J.A.R.V.I.S. logo with a chunky block bar filling up;
 *   3. a blinking "READY!", then the live interface takes over.
 *
 * Everything moves in hard steps, the way old arcade hardware drew, so there
 * is no smooth tweening and nothing heavy for the browser to animate. The
 * timing lives in T below; App.tsx waits BOOT_MS before handing over.
 */

/** Stage boundaries in milliseconds from power-on. */
const T = { logo: 1100, ready: 2400 }

/** How long App waits for this screen before the live interface appears. */
export const BOOT_MS = 3200

const LOG = ['JARVIS SYSTEM ROM V1.0', 'MEMORY CHECK ...... OK', 'SOUND ............ OK', 'VOICE ............ OK']

const CELLS = 12

export function Boot() {
  const phase = useStore((s) => s.phase)
  const [t, setT] = useState(0)

  // One wall-clock timer (not requestAnimationFrame, which stalls in a
  // background tab), ticking in coarse 100 ms steps: that is all a stepped
  // animation needs, and it keeps the boot nearly free to run.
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

  const lines = Math.min(LOG.length, Math.floor(t / (T.logo / (LOG.length + 1))))
  const filled = Math.min(CELLS, Math.floor(((t - T.logo) / (T.ready - T.logo - 200)) * CELLS))

  return (
    <div className="boot boot-arcade">
      {t < T.logo ? (
        <div className="arc-rom">
          {LOG.slice(0, lines).map((l) => (
            <div key={l}>{l}</div>
          ))}
          <span className="arc-cursor" />
        </div>
      ) : (
        <div className="arc-center">
          <div className="arc-logo">J.A.R.V.I.S.</div>
          {t < T.ready ? (
            <div className="arc-bar">
              {Array.from({ length: CELLS }, (_, i) => (
                <span key={i} className="arc-cell" data-on={i < filled ? '1' : '0'} />
              ))}
            </div>
          ) : (
            <div className="arc-ready">READY!</div>
          )}
          <div className="arc-credit">© 1986 JARVIS SYSTEMS · CREDIT 01</div>
        </div>
      )}
    </div>
  )
}
