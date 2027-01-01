import { useEffect, useState } from 'react'
import { useStore } from '../store'
import { LANG } from '../config'
import { sendFrame, watchSettings, watchConnection, type SettingsFrame } from '../lib/bridge'

const es = LANG === 'es'
const t = (en: string, sp: string) => (es ? sp : en)

type Field = {
  key: string
  label: string
  options?: Array<[string, string]>
  kind?: 'number' | 'text' | 'secret'
  /** What is in effect when nothing is set. */
  def?: string
}

const FIELDS: Field[] = [
  { key: 'language', def: LANG, label: t('Language', 'Idioma'), options: [['en', 'English'], ['es', 'Español']] },
  {
    key: 'model', def: 'sonnet',
    label: t('Model for real work', 'Modelo para el trabajo'),
    options: [['sonnet', t('Sonnet (quick, default)', 'Sonnet (rápido, por defecto)')], ['opus', t('Opus (smartest, slower)', 'Opus (el más listo, más lento)')], ['haiku', t('Haiku (fastest)', 'Haiku (el más rápido)')]],
  },
  {
    key: 'effort', def: 'medium',
    label: t('How hard he thinks', 'Cuánto piensa'),
    options: [['low', t('Low', 'Poco')], ['medium', t('Medium (default)', 'Medio (por defecto)')], ['high', t('High', 'Mucho')]],
  },
  { key: 'quickModel', def: 'haiku', label: t('Small talk on Haiku', 'Charla rápida con Haiku'), options: [['haiku', t('On', 'Sí')], ['0', t('Off', 'No')]] },
  { key: 'voiceSpeed', label: t('Voice speed (0.7 to 1.6)', 'Velocidad de la voz (0,7 a 1,6)'), kind: 'number' },
  { key: 'city', label: t('City for the weather', 'Ciudad para el tiempo'), kind: 'text' },
  { key: 'briefing', def: '1', label: t('Daily briefing', 'Resumen diario'), options: [['1', t('On', 'Sí')], ['0', t('Off', 'No')]] },
  { key: 'instant', def: '1', label: t('Instant PC commands', 'Órdenes instantáneas'), options: [['1', t('On', 'Sí')], ['0', t('Off', 'No')]] },
  { key: 'askFirst', def: '1', label: t('Ask before acting', 'Preguntar antes de actuar'), options: [['1', t('On', 'Sí')], ['0', t('Off (refuse instead)', 'No (rechazar)')]] },
  { key: 'echoGuard', def: '0', label: t('Echo guard (laptop speakers)', 'Anti-eco (altavoces del portátil)'), options: [['0', t('Off', 'No')], ['1', t('On', 'Sí')]] },
  { key: 'autoUpdate', def: '1', label: t('Update when starting', 'Actualizar al arrancar'), options: [['1', t('On', 'Sí')], ['0', t('Off', 'No')]] },
  {
    key: 'screen',
    def: '0',
    label: t('Screen reading (some antivirus blocks it)', 'Leer la pantalla (algún antivirus lo bloquea)'),
    options: [['0', t('Off', 'No')], ['1', t('On', 'Sí')]],
  },
  {
    key: 'pilot',
    def: '1',
    label: t('Pilot mode (Jarvis clicks and types in your apps)', 'Modo piloto (Jarvis pulsa y escribe en sus apps)'),
    options: [['1', t('On', 'Sí')], ['0', t('Off', 'No')]],
  },
  {
    key: 'google',
    def: '0',
    label: t('Gmail, Calendar, Drive (link them in claude.ai first)', 'Gmail, Calendar, Drive (antes vincúlelos en claude.ai)'),
    options: [['0', t('Off', 'No')], ['1', t('On', 'Sí')]],
  },
  {
    key: 'phone',
    def: '0',
    label: t('Phone beside the PC (home Wi-Fi only)', 'Móvil junto al PC (solo en el Wi-Fi de casa)'),
    options: [['0', t('Off', 'No')], ['1', t('On', 'Sí')]],
  },
  { key: 'telegramToken', label: t('Telegram bot token (from @BotFather)', 'Token del bot de Telegram (de @BotFather)'), kind: 'secret' },
  { key: 'telegramChat', label: t('Telegram chat id (the bot tells you)', 'Chat de Telegram (se lo dice el bot)'), kind: 'text' },
]

/** Restarting: reload the page once the bridge is back, so new settings for
 *  the page itself (language, voice speed) take effect too. */
let reloadOnReconnect = false

/**
 * The settings screen (O). Everything start.bat can set, without editing it.
 * Saved to ~/.jarvis/settings.json; "Save and restart" applies it at once.
 */
export function Settings() {
  const open = useStore((s) => s.showSettings)
  const [frame, setFrame] = useState<SettingsFrame | null>(null)
  const [values, setValues] = useState<Record<string, string>>({})
  const [startup, setStartup] = useState(false)
  const [note, setNote] = useState('')

  useEffect(() => {
    watchSettings((f) => {
      setFrame(f)
      setValues(f.values)
      setStartup(f.startup)
    })
    watchConnection((state) => {
      if (state === 'reconnected' && reloadOnReconnect) location.reload()
    })
  }, [])

  useEffect(() => {
    if (open) {
      setNote('')
      void sendFrame({ type: 'settings_get' }).then((ok) => {
        if (!ok) setNote(t('The bridge is not connected.', 'El puente no está conectado.'))
      })
    }
  }, [open])

  if (!open) return null
  const close = () => useStore.getState().setShowSettings(false)

  const save = (restart: boolean) => {
    void sendFrame({ type: 'settings_set', values, startup })
    if (restart && frame?.canRestart) {
      reloadOnReconnect = true
      setNote(t('Restarting… the page reloads by itself.', 'Reiniciando… la página se recarga sola.'))
      setTimeout(() => void sendFrame({ type: 'restart' }), 300)
    } else {
      setNote(t('Saved. Close Jarvis and start it again to apply.', 'Guardado. Cierre Jarvis y vuelva a abrirlo para aplicarlo.'))
    }
  }

  return (
    <div className="settings" role="dialog" aria-label="Settings" onKeyDown={(e) => e.key === 'Escape' && close()}>
      <div className="settings-title">{t('SETTINGS · O to close', 'AJUSTES · O para cerrar')}</div>
      {!frame ? (
        <div className="settings-note">{note || t('Loading…', 'Cargando…')}</div>
      ) : (
        <>
          {frame.phone && (
            <div className="settings-phone">
              <p>
                {t('On your phone, open ', 'En el móvil, abra ')}
                <b>{frame.phone.addresses[0] ?? t('(no network found)', '(no hay red)')}</b>
                {t(' to get the app. Pairing code: ', ' para descargar la app. Código para vincular: ')}
                <b>{frame.phone.code.replace(/(...)/, '$1 ')}</b>
              </p>
              {frame.phone.addresses.length > 1 && (
                <p>
                  {t('If that does not load: ', 'Si no carga: ')}
                  {frame.phone.addresses.slice(1).join(' · ')}
                </p>
              )}
              {frame.phone.paired > 0 && (
                <p>
                  {t('Paired phones: ', 'Móviles vinculados: ')}
                  {frame.phone.paired}{' '}
                  <button
                    type="button"
                    onClick={() => {
                      void sendFrame({ type: 'phones_forget' })
                      void sendFrame({ type: 'settings_get' })
                    }}
                  >
                    {t('Unpair all', 'Desvincular todos')}
                  </button>
                </p>
              )}
            </div>
          )}
          <div className="settings-grid">
            {FIELDS.map((f) => (
              <label key={f.key} className="settings-row">
                <span>{f.label}</span>
                {f.options ? (
                  <select value={values[f.key] || f.def || f.options[0][0]} onChange={(e) => setValues({ ...values, [f.key]: e.target.value })}>
                    {f.options.map(([v, l]) => (
                      <option key={v} value={v}>
                        {l}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    type={f.kind === 'number' ? 'number' : f.kind === 'secret' ? 'password' : 'text'}
                    autoComplete="off"
                    step={f.kind === 'number' ? 0.05 : undefined}
                    min={f.kind === 'number' ? 0.7 : undefined}
                    max={f.kind === 'number' ? 1.6 : undefined}
                    value={values[f.key] ?? ''}
                    placeholder={f.kind === 'number' ? '1.15' : f.key === 'city' ? t('e.g. Madrid', 'p. ej. Madrid') : ''}
                    onChange={(e) => setValues({ ...values, [f.key]: e.target.value })}
                  />
                )}
              </label>
            ))}
            {frame.windows && (
              <label className="settings-row">
                <span>{t('Start with Windows', 'Arrancar con Windows')}</span>
                <select value={startup ? '1' : '0'} onChange={(e) => setStartup(e.target.value === '1')}>
                  <option value="0">{t('Off', 'No')}</option>
                  <option value="1">{t('On', 'Sí')}</option>
                </select>
              </label>
            )}
          </div>
          <div className="settings-actions">
            {frame.canRestart && (
              <button type="button" className="settings-primary" onClick={() => save(true)}>
                {t('Save and restart', 'Guardar y reiniciar')}
              </button>
            )}
            <button type="button" onClick={() => save(false)}>
              {t('Save', 'Guardar')}
            </button>
            <button type="button" onClick={close}>
              {t('Close', 'Cerrar')}
            </button>
          </div>
          {note && <div className="settings-note">{note}</div>}
        </>
      )}
    </div>
  )
}
