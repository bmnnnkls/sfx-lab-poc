import { SILENT_BLOCK } from '../../block'
import type { DspNode, NodeDefinition, NodeIO, ParamFrame, ParamSpec, ProcessContext } from '../../types'
import { HeldParams, everyParam } from '../held-params'
import { analysePitch, createPitchWork } from './yin'

/** The rate the analysis runs at: high enough for a kHz fundamental, low enough to be cheap (the input is averaged down to it). */
const TARGET_RATE = 12000
/** How much sound is looked at, in analysis samples (about 85 ms: enough for two periods of 50 Hz), and how often it is looked at. */
const WINDOW = 1024
const HOP = 256

const PARAMS: readonly ParamSpec[] = [
  { id: 'low', label: 'Lowest', min: 30, max: 500, default: 60, unit: 'Hz' },
  { id: 'high', label: 'Highest', min: 200, max: 3000, default: 1200, unit: 'Hz' },
  { id: 'threshold', label: 'Confidence', min: 0, max: 1, default: 0.6, step: 0.01 },
]

/**
 * Finds the pitch of a sound: its frequency in Hz and how sure it is. The frequency holds the last pitch it was sure about, so a
 * pause or a noisy moment does not make it jump to 0; it is 0 until the first one. It lags the sound by roughly 50 ms.
 */
class PitchDetector implements DspNode {
  /** Read per frame as before: the analysis reads them only now and then, so nothing is worked out per frame. */
  private readonly held = new HeldParams(PARAMS, everyParam(PARAMS))
  private readonly ring = new Float32Array(WINDOW)
  private readonly frame = new Float32Array(WINDOW)
  private readonly work = createPitchWork(this.frame)
  private write = 0
  private filled = 0
  private sinceAnalysis = 0
  private sum = 0
  private summed = 0
  private frequency = 0
  private confidence = 0

  reset(): void {
    this.held.reset()
    this.ring.fill(0)
    this.write = 0
    this.filled = 0
    this.sinceAnalysis = 0
    this.sum = 0
    this.summed = 0
    this.frequency = 0
    this.confidence = 0
  }

  private analyse(): void {
    const current = this.held.current
    // Unwrap the ring so the oldest sample comes first.
    for (let i = 0; i < WINDOW; i++) this.frame[i] = this.ring[(this.write + i) % WINDOW] as number
    const work = this.work
    work.lowHz = current[0] as number
    work.highHz = current[1] as number
    analysePitch(work)
    this.confidence = work.confidence
    if (work.frequency > 0 && work.confidence >= (current[2] as number)) this.frequency = work.frequency
  }

  process({ frames, sampleRate }: ProcessContext, io: NodeIO, params: ParamFrame): void {
    const frequency = io.outputs[0]?.[0]
    const confidence = io.outputs[1]?.[0]
    // An unconnected input is silence; read through a block of it, not `input?.[i] ?? 0`, which boxes a double a frame (rule 1).
    const input = io.inputs[0]?.[0] ?? SILENT_BLOCK
    const varying = this.held.begin(params) > 0
    const factor = Math.max(1, Math.round(sampleRate / TARGET_RATE))
    const rate = sampleRate / factor
    // Passed in the work, not as an argument, which would box it (ADR-0005 rule 1).
    this.work.sampleRate = rate
    for (let i = 0; i < frames; i++) {
      if (varying) this.held.frame(i)
      // A sample that is not a number would sit in the window until it scrolled out; it counts as silence (ADR-0005 rule 4).
      const sample = input[i] as number
      this.sum += Number.isFinite(sample) ? sample : 0
      this.summed++
      if (this.summed === factor) {
        this.ring[this.write] = this.sum / factor
        this.write = (this.write + 1) % WINDOW
        this.filled = Math.min(WINDOW, this.filled + 1)
        this.sum = 0
        this.summed = 0
        if (this.filled === WINDOW && ++this.sinceAnalysis >= HOP) {
          this.sinceAnalysis = 0
          this.analyse()
        }
      }
      if (frequency) frequency[i] = this.frequency
      if (confidence) confidence[i] = this.confidence
    }
  }
}

export const pitchNode: NodeDefinition = {
  type: 'pitch',
  label: 'Pitch detector',
  inputs: [{ id: 'in', label: 'In', kind: 'audio', carries: 'audio' }],
  outputs: [
    { id: 'out', label: 'Freq', kind: 'audio', carries: 'value', channels: 1 },
    { id: 'confidence', label: 'Sure', kind: 'audio', carries: 'unipolar', channels: 1 },
  ],
  params: PARAMS,
  channels: 'mono',
  create: () => new PitchDetector(),
}
