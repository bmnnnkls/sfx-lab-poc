import { followerNode } from './nodes/analysis/follower.node'
import { levelNode } from './nodes/analysis/level.node'
import { pitchNode } from './nodes/analysis/pitch.node'
import { barNode, displayNode, ledNode } from './nodes/indicator.nodes'
import { combNode } from './nodes/comb.node'
import { compressorNode } from './nodes/compressor.node'
import { delayNode } from './nodes/delay.node'
import { downmixNode } from './nodes/downmix.node'
import { eqNode } from './nodes/eq.node'
import { envelopeNode } from './nodes/envelope.node'
import { filterNode } from './nodes/filter.node'
import { gainNode } from './nodes/gain.node'
import { geigerNode } from './nodes/geiger.node'
import { lfoNode } from './nodes/lfo.node'
import { noiseNode } from './nodes/noise.node'
import { noteNode } from './nodes/note.node'
import { midiCCNode } from './nodes/midi-cc.node'
import { oscillatorNode } from './nodes/oscillator.node'
import { outputNode } from './nodes/output.node'
import { panNode } from './nodes/pan.node'
import { perlinNode } from './nodes/perlin.node'
import { pingPongNode } from './nodes/ping-pong.node'
import { randomNode } from './nodes/random.node'
import { groupInNode, masterInNode, returnInNode } from './nodes/return-in.node'
import { reverbNode } from './nodes/reverb.node'
import { sendNode } from './nodes/send.node'
import { samplerNode } from './nodes/sampler.node'
import { tuningNode } from './nodes/tuning.node'
import { trackAudioNode } from './nodes/track-audio.node'
import { trackInNode } from './nodes/track-in.node'
import { trackOutNode } from './nodes/track-out.node'
import { widthNode } from './nodes/width.node'
import { controlNode } from './nodes/control.node'
import { absNode, addNode, clampNode, compareNode, constantNode, divideNode, invertNode, maxNode, minNode, multiplyNode, subtractNode } from './nodes/math/arithmetic'
import { dbToGainNode, gainToDbNode, hzToMsNode, msToHzNode, ratioToSemitonesNode, semitonesToRatioNode } from './nodes/math/conversions'
import { clockNode, controlDelayNode, counterNode, dividerNode, edgeNode, flipFlopNode, schmittNode } from './nodes/math/logic'
import { sampleHoldNode } from './nodes/math/sample-hold.node'
import { hzToMidiNode, midiToHzNode } from './nodes/math/midi'
import { mapRangeNode, mixNode, quantizeNode } from './nodes/math/shaping'
import { smoothNode } from './nodes/math/smooth.node'
import { selectorNode } from './nodes/selector.node'
import { switchNode } from './nodes/switch.node'
import { xyPadNode } from './nodes/xy-pad.node'
import { audioRouterNode } from './nodes/audio-router.node'
import { audioSelectorNode } from './nodes/audio-selector.node'
import { audioSwitchNode } from './nodes/audio-switch.node'
import { crossfaderNode } from './nodes/crossfader.node'
import { withActive } from './active'
import { documented } from './document'
import { nodeDocs } from './node-docs'
import type { NodeDefinition } from './types'

const definitions: readonly NodeDefinition[] = [
  noteNode,
  midiCCNode,
  oscillatorNode,
  noiseNode,
  geigerNode,
  samplerNode,
  tuningNode,
  envelopeNode,
  gainNode,
  filterNode,
  combNode,
  lfoNode,
  perlinNode,
  randomNode,
  delayNode,
  reverbNode,
  compressorNode,
  eqNode,
  outputNode,
  trackInNode,
  trackOutNode,
  panNode,
  widthNode,
  pingPongNode,
  downmixNode,
  returnInNode,
  masterInNode,
  groupInNode,
  sendNode,
  trackAudioNode,
  controlNode,
  xyPadNode,
  switchNode,
  selectorNode,
  ledNode,
  displayNode,
  barNode,
  addNode,
  multiplyNode,
  invertNode,
  minNode,
  maxNode,
  clampNode,
  mapRangeNode,
  quantizeNode,
  smoothNode,
  mixNode,
  compareNode,
  midiToHzNode,
  hzToMidiNode,
  subtractNode,
  divideNode,
  absNode,
  constantNode,
  semitonesToRatioNode,
  ratioToSemitonesNode,
  dbToGainNode,
  gainToDbNode,
  hzToMsNode,
  msToHzNode,
  sampleHoldNode,
  schmittNode,
  edgeNode,
  flipFlopNode,
  counterNode,
  clockNode,
  dividerNode,
  controlDelayNode,
  followerNode,
  levelNode,
  pitchNode,
  // The routing nodes (ADR-0008 rule 11, I4b step 8), last, so every row the harness and the probe had keeps its place.
  audioSelectorNode,
  audioRouterNode,
  crossfaderNode,
  audioSwitchNode,
]

/**
 * Every node type, with the words that go with it (`node-docs.ts`) attached, and the `active` switch appended last to those that
 * have one (`withActive`, after the words, since the category decides; ADR-0008 rule 1).
 */
export const nodeDefinitions: readonly NodeDefinition[] = definitions.map((definition) => withActive(documented(definition, nodeDocs[definition.type])))

const byType = new Map(nodeDefinitions.map((definition) => [definition.type, definition]))

export const findNodeDefinition = (type: string): NodeDefinition | undefined => byType.get(type)

export const requireNodeDefinition = (type: string): NodeDefinition => {
  const definition = byType.get(type)
  if (!definition) throw new Error(`Unknown node type: ${type}`)
  return definition
}

/**
 * Test only: makes `definition` findable by its type (`findNodeDefinition`, `requireNodeDefinition`) without adding it to
 * `nodeDefinitions`, so the palette, the docs and the pinned signatures never see it. Returns what takes it out again. Used by
 * the tests of a setting that no shipped node reads yet (`oversampling`, I5 step 4).
 */
export const registerTestNodeDefinition = (definition: NodeDefinition): (() => void) => {
  if (byType.has(definition.type)) throw new Error(`Node type already registered: ${definition.type}`)
  byType.set(definition.type, definition)
  return () => {
    byType.delete(definition.type)
  }
}
