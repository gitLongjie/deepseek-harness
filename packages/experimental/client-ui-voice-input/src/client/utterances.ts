/** Pause-sized utterance splitting for live dictation at the recognizer's 16 kHz rate. */

/** Sample rate of PCM sent to the Host recognizer. */
export const UTTERANCE_SAMPLE_RATE = 16000

/** Pause and level settings for closing one sentence while capture continues. */
export interface UtteranceSplitOptions {
  /** RMS at or above this level counts as speech. */
  readonly threshold?: number
  /** Trailing silence that closes a sentence. */
  readonly silenceSeconds?: number
  /** Shortest speech retained as a sentence. */
  readonly minSpeechSeconds?: number
  /** Longest speech kept in one sentence when the speaker does not pause. */
  readonly maxSpeechSeconds?: number
  /** Quiet audio kept ahead of the first speech frame. */
  readonly prerollSeconds?: number
}

/**
 * Close a sentence after a short pause so recognition can insert it before Stop.
 * Durations match the local recognizer's default silence gap and segment limit.
 */
export class UtteranceSplitter {
  private readonly threshold: number
  private readonly silenceSamples: number
  private readonly minSpeechSamples: number
  private readonly maxSpeechSamples: number
  private readonly prerollSamples: number
  private preroll: Float32Array<ArrayBufferLike> = new Float32Array(0)
  private chunks: Float32Array[] = []
  private speechSamples = 0
  private trailingSilence = 0
  private heard = false
  private readonly ready: Float32Array[] = []

  /**
   * @param options - pause and level settings; omitted fields use the local recognizer's defaults.
   */
  constructor(options: UtteranceSplitOptions = {}) {
    this.threshold = options.threshold ?? 0.02
    this.silenceSamples = Math.round((options.silenceSeconds ?? 0.5) * UTTERANCE_SAMPLE_RATE)
    this.minSpeechSamples = Math.round((options.minSpeechSeconds ?? 0.25) * UTTERANCE_SAMPLE_RATE)
    this.maxSpeechSamples = Math.round((options.maxSpeechSeconds ?? 30) * UTTERANCE_SAMPLE_RATE)
    this.prerollSamples = Math.round((options.prerollSeconds ?? 0.3) * UTTERANCE_SAMPLE_RATE)
  }

  /**
   * Accept one mono frame. Copies it, because the audio callback may reuse the buffer.
   * @param frame - 16 kHz mono samples.
   */
  push(frame: Float32Array): void {
    if (frame.length === 0) return
    const copy = frame.slice()
    const speaking = rms(copy) >= this.threshold
    if (!this.heard) {
      this.preroll = tail(this.preroll, copy, this.prerollSamples)
      if (!speaking) return
      this.heard = true
      const keptBefore = Math.max(0, this.preroll.length - copy.length)
      if (keptBefore > 0) this.chunks.push(this.preroll.subarray(0, keptBefore).slice())
      this.preroll = new Float32Array(0)
    }
    this.chunks.push(copy)
    if (speaking) {
      this.trailingSilence = 0
      this.speechSamples += copy.length
    } else this.trailingSilence += copy.length
    const paused = this.speechSamples >= this.minSpeechSamples && this.trailingSilence >= this.silenceSamples
    if (paused || this.speechSamples >= this.maxSpeechSamples) this.close()
  }

  /**
   * Read one sentence closed by a pause.
   * @returns its samples, or undefined when none is waiting.
   */
  take(): Float32Array | undefined { return this.ready.shift() }

  /**
   * Close the open sentence when Stop ends capture.
   * @returns that unfinished sentence, or undefined when it is shorter than the minimum.
   */
  finish(): Float32Array | undefined {
    if (!(this.heard && this.speechSamples >= this.minSpeechSamples)) {
      this.resetOpen()
      return undefined
    }
    const utterance = join(this.chunks)
    this.resetOpen()
    return utterance
  }

  private close(): void {
    this.ready.push(join(this.chunks))
    this.resetOpen()
  }

  private resetOpen(): void {
    this.chunks = []
    this.speechSamples = 0
    this.trailingSilence = 0
    this.heard = false
    this.preroll = new Float32Array(0)
  }
}

/**
 * Resample mono audio to the recognizer rate.
 * @param input - samples at `fromRate`.
 * @param fromRate - source sample rate.
 * @param toRate - destination sample rate.
 * @returns a copied buffer at `toRate`.
 */
export function resampleMono(input: Float32Array, fromRate: number, toRate = UTTERANCE_SAMPLE_RATE): Float32Array {
  if (input.length === 0 || fromRate === toRate) return input.slice()
  const length = Math.max(1, Math.round(input.length * toRate / fromRate))
  const out = new Float32Array(length)
  const ratio = fromRate / toRate
  for (let i = 0; i < length; i++) {
    const position = i * ratio
    const index = Math.floor(position)
    const current = input[index] as number
    const next = input[index + 1]
    out[i] = next === undefined ? current : current + (next - current) * (position - index)
  }
  return out
}

function rms(frame: Float32Array): number {
  let sum = 0
  for (const sample of frame) sum += sample * sample
  return Math.sqrt(sum / frame.length)
}

function join(chunks: Float32Array[]): Float32Array {
  let length = 0
  for (const chunk of chunks) length += chunk.length
  const out = new Float32Array(length)
  let offset = 0
  for (const chunk of chunks) { out.set(chunk, offset); offset += chunk.length }
  return out
}

function tail(previous: Float32Array, next: Float32Array, max: number): Float32Array {
  const length = Math.min(max, previous.length + next.length)
  const out = new Float32Array(length)
  const keepPrevious = Math.max(0, length - next.length)
  if (keepPrevious > 0) out.set(previous.subarray(previous.length - keepPrevious))
  out.set(next.subarray(Math.max(0, next.length - (length - keepPrevious))), keepPrevious)
  return out
}
