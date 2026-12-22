import { useStore } from '../store'
import { LANG } from '../config'

/** `mcp__jarvis_chrome__chrome_click` -> `chrome click`. */
const pretty = (raw: string) =>
  raw.startsWith('mcp__')
    ? raw.split('__').slice(2).join(' ').replace(/_/g, ' ')
    : raw

/**
 * Ask first: Jarvis wants to do something that changes the world (click,
 * type, send) and is waiting for a yes. Say "yes" / "sí", press Y or click
 * Allow; "no", N, Escape or Decline stops it. A minute with no answer is a no.
 */
export function Confirm() {
  const confirm = useStore((s) => s.confirm)
  if (!confirm) return null
  const es = LANG === 'es'
  return (
    <div className="confirm" role="alertdialog" aria-label={es ? 'Confirmar acción' : 'Confirm action'}>
      <div className="confirm-title">{es ? 'JARVIS PIDE PERMISO' : 'JARVIS ASKS FIRST'}</div>
      <div className="confirm-tool">{pretty(confirm.tool)}</div>
      {confirm.detail && <pre className="confirm-detail">{confirm.detail}</pre>}
      <div className="confirm-actions">
        <button type="button" className="confirm-yes" onClick={() => confirm.answer(true)}>
          {es ? 'Permitir · S' : 'Allow · Y'}
        </button>
        <button type="button" className="confirm-no" onClick={() => confirm.answer(false)}>
          {es ? 'Rechazar · N' : 'Decline · N'}
        </button>
      </div>
      <div className="confirm-hint">{es ? 'o diga «sí» o «no»' : 'or say “yes” or “no”'}</div>
    </div>
  )
}
