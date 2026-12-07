// @vitest-environment jsdom
/** The answer speak control reads prose and stops on a second click or unmount. */
import { afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { MessageId } from '@deepseek-ai/dsh-api-remotes/client'
import { AnswerSpeech, speakableAnswer } from '../src/client/AnswerSpeech.tsx'
import { zh } from '../src/client/locales.ts'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

const t = (key: keyof typeof zh) => zh[key]

class FakeUtterance {
  lang = ''
  onend: (() => void) | null = null
  onerror: (() => void) | null = null
  constructor(readonly text: string) {}
}

function stubSpeech() {
  const spoken: FakeUtterance[] = []
  const cancel = vi.fn()
  const speak = vi.fn((utterance: FakeUtterance) => { spoken.push(utterance) })
  vi.stubGlobal('SpeechSynthesisUtterance', FakeUtterance)
  vi.stubGlobal('speechSynthesis', { speak, cancel })
  return { spoken, cancel, speak }
}

it('drops code and links from the spoken text', () => {
  expect(speakableAnswer('看这段\n```js\nconst n = 1\n```\n和 `id` 以及 [文档](https://example.com)')).toBe('看这段 和 以及')
  expect(speakableAnswer('```\nonly code\n```')).toBe('')
})

it('hides the control when the answer has no prose', () => {
  stubSpeech()
  render(<AnswerSpeech messageId={'m' as MessageId} text={'```\ncode\n```'} t={t} />)
  expect(screen.queryByRole('button', { name: '朗读' })).toBeNull()
})

it('speaks the answer and stops on a second click', () => {
  const speech = stubSpeech()
  render(<AnswerSpeech messageId={'m' as MessageId} text={'你好'} t={t} />)
  fireEvent.click(screen.getByRole('button', { name: '朗读' }))
  expect(speech.speak).toHaveBeenCalledOnce()
  expect(speech.spoken[0]?.text).toBe('你好')
  expect(speech.spoken[0]?.lang).toBe('zh-CN')
  fireEvent.click(screen.getByRole('button', { name: '停止朗读' }))
  expect(speech.cancel).toHaveBeenCalled()
  expect(screen.getByRole('button', { name: '朗读' })).toBeTruthy()
})

it('returns to idle when playback ends or fails, and cancels on unmount', () => {
  const speech = stubSpeech()
  const view = render(<AnswerSpeech messageId={'m' as MessageId} text={'你好'} t={t} />)
  fireEvent.click(screen.getByRole('button', { name: '朗读' }))
  act(() => { speech.spoken[0]?.onend?.() })
  expect(screen.getByRole('button', { name: '朗读' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '朗读' }))
  act(() => { speech.spoken[1]?.onerror?.() })
  expect(screen.getByRole('button', { name: '朗读' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '朗读' }))
  view.unmount()
  expect(speech.cancel).toHaveBeenCalled()
})

it('ignores a late end after another message took over', () => {
  const speech = stubSpeech()
  const first = render(<AnswerSpeech messageId={'a' as MessageId} text={'甲'} t={t} />)
  render(<AnswerSpeech messageId={'b' as MessageId} text={'乙'} t={t} />)
  fireEvent.click(screen.getAllByRole('button', { name: '朗读' })[0]!)
  fireEvent.click(screen.getByRole('button', { name: '朗读' }))
  act(() => { speech.spoken[0]?.onend?.() })
  expect(screen.getByRole('button', { name: '停止朗读' })).toBeTruthy()
  const cancels = speech.cancel.mock.calls.length
  first.unmount()
  expect(speech.cancel.mock.calls.length).toBe(cancels)
})
