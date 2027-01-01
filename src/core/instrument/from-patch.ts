import { DEFAULT_TEMPO, type TrackExpression } from '../dsp'
import { createTrackExpression } from '../midi'
import type { Patch } from '../patch'
import type { SampleLookup } from '../sample'
import { FxGraph } from './fx-graph'
import { Instrument } from './instrument'
import { compileGraphPlan, compileInstrumentPlan } from './plan'
import type { NonFiniteCount } from './sanitize'
import { type BuiltVoices, voiceWidthOf } from './voice-width'
import { VoiceRun } from './voice-run'

/*
 * An instrument or an insert graph made straight from a flat patch, its plan compiled here: for the tests and the harness, which
 * build them by hand. The engine makes them from the plans its commands carry (ADR-0010 rule 1); these compile with the settings
 * `diffProject` would (the sample rate, the samples' played channels the bank knows, the voices' width), so the two are the same.
 */

/** `new Instrument` from a patch: the plan compiled for `voiceSettings` and the bank's samples, then built. The arguments are the constructor's. */
export const instrumentFromPatch = (
  patch: Patch,
  sampleRate: number,
  voiceSettings: BuiltVoices,
  samples: SampleLookup,
  tempo = DEFAULT_TEMPO,
  expression: TrackExpression = createTrackExpression(),
  nonFinite: NonFiniteCount,
  run: VoiceRun = new VoiceRun(),
): Instrument => {
  const plan = compileInstrumentPlan(patch, { sampleRate, ...(samples.infos ? { samples: samples.infos } : {}), voiceWidth: voiceWidthOf(voiceSettings) })
  return new Instrument(plan, sampleRate, voiceSettings, samples, tempo, expression, nonFinite, run)
}

/**
 * `new FxGraph` from a patch: the plan compiled for `handed` channels at its *Track in* (absent: one, and two at a *Return in*,
 * *Group in* or *Master in*) and the owner's `output` channels, then built.
 */
export const fxGraphFromPatch = (
  patch: Patch,
  sampleRate: number,
  samples: SampleLookup,
  tempo = DEFAULT_TEMPO,
  nonFinite: NonFiniteCount,
  handed?: number,
  output = 2,
): FxGraph => {
  const plan = compileGraphPlan(patch, { sampleRate, ...(samples.infos ? { samples: samples.infos } : {}) }, handed, output)
  return new FxGraph(plan, sampleRate, samples, tempo, nonFinite)
}
