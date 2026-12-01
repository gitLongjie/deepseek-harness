/** Pause detection closes one sentence without waiting for Stop. */
import { expect, it } from 'vitest'
import { resampleMono, UtteranceSplitter } from '../src/client/utterances.ts'

const fast = { threshold: 0.5, silenceSeconds: 0.001, minSpeechSeconds: 0.001, maxSpeechSeconds: 0.004, prerollSeconds: 0.002 }
const loud = (length: number, level = 1): Float32Array => new Float32Array(length).fill(level)
const quiet = (length: number): Float32Array => new Float32Array(length)

it('keeps silence and short bursts until a real sentence pauses or is stopped', () => {
  const splitter = new UtteranceSplitter(fast)
  splitter.push(new Float32Array(0))
  splitter.push(quiet(32))
  expect(splitter.take()).toBeUndefined()
  splitter.push(loud(8))
  splitter.push(quiet(16))
  expect(splitter.take()).toBeUndefined()
  expect(splitter.finish()).toBeUndefined()
  splitter.push(loud(16))
  splitter.push(quiet(8))
  splitter.push(loud(16))
  const unfinished = splitter.finish()
  expect(unfinished?.length).toBe(40)
  expect(unfinished?.[0]).toBe(1)
  expect(splitter.take()).toBeUndefined()
})

it('emits a sentence after a pause, including preroll, and cuts a long sentence without one', () => {
  const splitter = new UtteranceSplitter(fast)
  const source = quiet(32)
  splitter.push(source)
  source.fill(9)
  splitter.push(loud(16))
  splitter.push(quiet(16))
  const sentence = splitter.take()
  expect(sentence?.length).toBe(48)
  expect(sentence?.[0]).toBe(0)
  expect(sentence?.[16]).toBe(1)
  expect(splitter.take()).toBeUndefined()
  splitter.push(loud(100))
  const cut = splitter.take()
  expect(cut?.length).toBe(100)
  expect(cut?.[0]).toBe(1)
  expect(splitter.finish()).toBeUndefined()
})

it('resamples to the recognizer rate and keeps an equal-rate copy', () => {
  const same = new Float32Array([0.25])
  expect(resampleMono(same, 16000)).toEqual(same)
  expect(resampleMono(same, 16000)).not.toBe(same)
  expect(resampleMono(new Float32Array(), 48000)).toEqual(new Float32Array())
  expect(resampleMono(new Float32Array([0.5]), 48000)[0]).toBeCloseTo(0.5)
  expect(Array.from(resampleMono(new Float32Array([0, 1]), 8000))).toEqual([0, 0.5, 1, 1])
})
