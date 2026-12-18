import type { TuningData } from '../tuning'
import type { SampleData, SampleLookup, SampleLoop } from './types'

/**
 * Decoded samples held by the audio engine, their loops and their files' channel counts. Loops and counts are kept apart from
 * the audio, so they may arrive before their sample's audio (a bounce sends the project first, and a graph is compiled before
 * any audio is decoded) and outlive a `sample/add` of the same id.
 */
export class SampleBank implements SampleLookup {
  private readonly samples = new Map<string, SampleData>()
  private readonly loops = new Map<string, SampleLoop>()
  readonly infos = new Map<string, { readonly channels: number }>()
  /** The project's tuning files, by id (`tuning/setFile`): the *Tuning* node reads them. */
  readonly tunings = new Map<string, TuningData>()

  set(sample: SampleData): void {
    this.samples.set(sample.id, sample)
  }

  get(id: string): SampleData | undefined {
    return this.samples.get(id)
  }

  delete(id: string): void {
    this.samples.delete(id)
  }

  /** Sets or clears (null) a sample's loop. */
  setLoop(id: string, loop: SampleLoop | null): void {
    if (loop) this.loops.set(id, loop)
    else this.loops.delete(id)
  }

  loopOf(id: string): SampleLoop | undefined {
    return this.loops.get(id)
  }

  /** Sets a sample's file channel count (`SampleInfo.channels`), or forgets it (null): a sample the project no longer lists. */
  setChannels(id: string, channels: number | null): void {
    if (channels === null) this.infos.delete(id)
    else this.infos.set(id, { channels })
  }

  /** Sets a tuning file's data (worked out by the sender, `tuningDataOf`), or forgets it (null): a file the project no longer holds. */
  setTuning(id: string, data: TuningData | null): void {
    if (data === null) this.tunings.delete(id)
    else this.tunings.set(id, data)
  }
}
