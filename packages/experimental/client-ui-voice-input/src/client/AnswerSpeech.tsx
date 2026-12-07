/** Read one finalized answer aloud from the assistant action row. */
import { useEffect, useState } from 'react'
import { IconPlayOutlineRegular, IconStopFillRegular, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives'
import type { MessageId } from '@deepseek-ai/dsh-api-remotes/client'
import type { VoiceKey } from './locales.ts'
import css from './AnswerSpeech.module.css'

/** Translator for the voice dictionaries. */
type VoiceTranslate = (key: VoiceKey) => string

/** Props the assistant action row passes into the speak control. */
export interface AnswerSpeechProps {
  messageId: MessageId
  text: string
  t: VoiceTranslate
}

let activeMessage: string | undefined
const listeners = new Set<() => void>()

function publish(next: string | undefined): void {
  activeMessage = next
  for (const listener of listeners) listener()
}

/**
 * Drop fenced code, inline code, and links so playback reads the prose.
 * @param text - the answer as shown.
 * @returns the sentence to speak, or empty when nothing remains.
 */
export function speakableAnswer(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`]*`/g, ' ')
    .replace(/!?\[[^\]]*]\([^)]*\)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * Play or stop the answer. A second click, or leaving the message, stops it.
 * @param props - the answer identity, its text, and the voice translator.
 * @returns the play button, or nothing when the answer has no prose.
 */
export function AnswerSpeech({ messageId, text, t }: AnswerSpeechProps) {
  const spoken = speakableAnswer(text)
  const [, redraw] = useState(0)
  useEffect(() => {
    const listener = (): void => { redraw(value => value + 1) }
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
      if (activeMessage !== messageId) return
      window.speechSynthesis.cancel()
      publish(undefined)
    }
  }, [messageId])
  if (spoken === '') return null
  const playing = activeMessage === messageId
  const label = t(playing ? 'stopSpeak' : 'speak')
  const toggle = (): void => {
    const synth = window.speechSynthesis
    if (playing) {
      synth.cancel()
      publish(undefined)
      return
    }
    synth.cancel()
    const utterance = new SpeechSynthesisUtterance(spoken)
    utterance.lang = 'zh-CN'
    const finish = (): void => {
      if (activeMessage !== messageId) return
      publish(undefined)
    }
    utterance.onend = finish
    utterance.onerror = finish
    publish(messageId)
    synth.speak(utterance)
  }
  return (
    <Tooltip label={label} side="bottom">
      <button type="button" className={css.action} aria-label={label} onClick={toggle}>
        {playing ? <IconStopFillRegular /> : <IconPlayOutlineRegular />}
      </button>
    </Tooltip>
  )
}
