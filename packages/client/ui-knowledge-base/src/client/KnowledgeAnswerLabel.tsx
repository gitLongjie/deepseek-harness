/**
 * Session-header label for the knowledge base that session answers from.
 * The ask action records the base; this label stays after the knowledge page closes.
 */
import type { KnowledgeViewHooks } from './contract/slots.ts'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import css from './KnowledgeAnswer.module.css'

/** Full header-label props. */
export type KnowledgeAnswerLabelProps =
  PropsRuntime<'conversation.session.header.actions'>
  & KnowledgeViewHooks
  & PropsLocale<'knowledge'>

/**
 * Render the knowledge base this session answers from.
 * @param props - composed slot props.
 * @returns the label, or null when this session has no bound base.
 */
export function KnowledgeAnswerLabel({
  sessionId,
  useView,
  t,
}: KnowledgeAnswerLabelProps) {
  const answer = useView(state => state.answers[sessionId])
  if (answer === undefined) return null
  return <span className={css.label}>{t('session.answer', { name: answer.name })}</span>
}
