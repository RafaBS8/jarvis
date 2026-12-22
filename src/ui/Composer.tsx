import { useEffect, useRef, useState } from 'react'
import { useStore } from '../store'
import { LANG } from '../config'

/**
 * Type instead of talk.
 *
 * Enter opens a box at the bottom of the screen; Enter again sends what is in
 * it as a question, exactly as if it had been said; Escape closes it. For a
 * noisy room, a word he keeps mishearing, or somewhere you would rather not
 * talk out loud. Works with the microphone muted (M) too.
 */
export function Composer({ onSend }: { onSend: (text: string) => void }) {
  const typing = useStore((s) => s.typing)
  const phase = useStore((s) => s.phase)
  const [text, setText] = useState('')
  const input = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (typing) input.current?.focus()
  }, [typing])

  if (!typing || phase === 'offline' || phase === 'boot') return null

  const close = () => {
    setText('')
    useStore.getState().setTyping(false)
  }

  return (
    <form
      className="composer"
      onSubmit={(e) => {
        e.preventDefault()
        const said = text.trim()
        if (!said) return close()
        setText('')
        onSend(said)
      }}
    >
      <input
        ref={input}
        value={text}
        maxLength={2000}
        spellCheck
        placeholder={LANG === 'es' ? 'Escriba a Jarvis y pulse Intro · Esc para cerrar' : 'Type to Jarvis and press Enter · Esc to close'}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault()
            e.stopPropagation()
            close()
          }
        }}
      />
    </form>
  )
}
