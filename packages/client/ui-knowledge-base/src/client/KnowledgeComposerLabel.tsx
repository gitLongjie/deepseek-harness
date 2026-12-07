import { IconLibraryOutline16 } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { KnowledgeViewHooks } from './contract/slots.ts'
import css from './KnowledgeComposerLabel.module.css'

/** Full composer knowledge-base control props. */
export type KnowledgeComposerLabelProps =
  PropsRuntime<'conversation.input.right'>
  & KnowledgeViewHooks
  & PropsLocale<'knowledge'>

/**
 * Show the session's bound knowledge base in the composer.
 * @param props - composed slot props.
 * @returns the selector button.
 */
export function KnowledgeComposerLabel({ sessionId, useView, inputActions, t }: KnowledgeComposerLabelProps) {
  const answer = useView(state => state.answers[sessionId])
  const label = answer?.name ?? t('composer.select')
  const actionLabel = answer === undefined
    ? t('composer.select')
    : t('composer.switch', { name: answer.name })
  return (
    <button
      type="button"
      className={css.label}
      aria-label={actionLabel}
      title={actionLabel}
      onMouseDown={(event) => { event.preventDefault() }}
      onClick={() => {
        const span = inputActions.captureInsertion()
        inputActions.insertText('@', span)
      }}
    >
      <IconLibraryOutline16 className={css.icon} />
      <span className={css.text}>{label}</span>
    </button>
  )
}
