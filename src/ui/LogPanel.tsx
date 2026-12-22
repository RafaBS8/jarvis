import { useEffect, useRef } from 'react'
import { useStore } from '../store'
import { LANG } from '../config'

/**
 * The live log (L): what the bridge has been doing — each question's timing,
 * the tools that ran or were refused, reminders, restarts, errors. The same
 * lines as the black window and jarvis-log.txt, without having to find them.
 */
export function LogPanel() {
  const show = useStore((s) => s.showLog)
  const log = useStore((s) => s.log)
  const end = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (show) end.current?.scrollIntoView({ block: 'end' })
  }, [show, log])

  if (!show) return null
  const time = (t: number) =>
    new Date(t).toLocaleTimeString(LANG === 'es' ? 'es-ES' : 'en-GB', { hour12: false })
  return (
    <div className="log-panel" aria-label="Live log">
      <div className="log-title">
        {LANG === 'es' ? 'REGISTRO EN DIRECTO · L para cerrar' : 'LIVE LOG · L to close'}
      </div>
      <div className="log-lines">
        {log.length === 0 && <div className="log-line">{LANG === 'es' ? 'Nada todavía.' : 'Nothing yet.'}</div>}
        {log.map((l, i) => (
          <div key={`${l.at}-${i}`} className={`log-line log-${l.level}`}>
            <span className="log-time">{time(l.at)}</span> {l.text.replace(/^\[jarvis\]\s*/, '')}
          </div>
        ))}
        <div ref={end} />
      </div>
    </div>
  )
}
