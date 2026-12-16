import { useEffect, useState } from 'react'
import { useStore } from '../store'

/**
 * The start-up screen, in the Gotham theme.
 *
 * Three quick beats, about three seconds in total:
 *   1. a few system lines fade in, one by one;
 *   2. the J.A.R.V.I.S. logo appears, lit by a passing gold spotlight, while
 *      a thin gold line fills underneath it;
 *   3. ONLINE, then the live interface takes over.
 *
 * Only a handful of elements fade and slide, all in CSS, so it costs next to
 * nothing to run. The timing lives in T below; App.tsx waits BOOT_MS before
 * handing over.
 */

/** Stage boundaries in milliseconds from power-on. */
const T = { logo: 1100, ready: 2500 }

/** How long App waits for this screen before the live interface appears. */
export const BOOT_MS = 3200

const LOG = ['Secure link ..... established', 'Voice ..... online', 'Systems ..... nominal']

export function Boot() {
  const phase = useStore((s) => s.phase)
  const [t, setT] = useState(0)

  // One wall-clock timer (not requestAnimationFrame, which stalls in a
  // background tab), ticking in coarse 100 ms steps: the fades themselves are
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

  const lines = Math.min(LOG.length, Math.floor(t / (T.logo / (LOG.length + 1))))
  const fill = Math.max(0, Math.min(1, (t - T.logo) / (T.ready - T.logo - 200)))

  return (
    <div className="boot boot-gotham">
      {t < T.logo ? (
        <div className="gb-log">
          {LOG.slice(0, lines).map((l) => (
            <div key={l}>{l}</div>
          ))}
        </div>
      ) : (
        <div className="gb-center">
          <div className="gb-logo">J.A.R.V.I.S.</div>
          {t < T.ready ? (
            <div className="gb-line">
              <span style={{ transform: `scaleX(${fill})` }} />
            </div>
          ) : (
            <div className="gb-ready">ONLINE</div>
          )}
        </div>
      )}
    </div>
  )
}
