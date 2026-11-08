import { followerNode } from './nodes/analysis/follower.node'
import { levelNode } from './nodes/analysis/level.node'
import { pitchNode } from './nodes/analysis/pitch.node'
import { barNode, displayNode, ledNode } from './nodes/indicator.nodes'
import { combNode } from './nodes/comb.node'
import { compressorNode } from './nodes/compressor.node'
import { delayNode } from './nodes/delay.node'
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
import { monoSumNode } from './nodes/mono-sum.node'
import { outputNode } from './nodes/output.node'
import { panNode } from './nodes/pan.node'
import { perlinNode } from './nodes/perlin.node'
import { pingPongNode } from './nodes/ping-pong.node'
import { randomNode } from './nodes/random.node'
import { groupInNode, masterInNode, returnInNode } from './nodes/return-in.node'
import { reverbNode } from './nodes/reverb.node'
import { sendNode } from './nodes/send.node'
import { samplerNode } from './nodes/sampler.node'
import { stereoReverbNode } from './nodes/stereo-reverb.node'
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
import { documented } from './document'
import { v2AsV1 } from './v2-as-v1'
import { nodeDocs } from './node-docs'
import type { NodeDefinition, NodeDefinitionV2 } from './types'

const plainDefinitions: readonly NodeDefinition[] = [
  v2AsV1(noteNode),
  v2AsV1(midiCCNode, { controlPorts: ['value'] }),
  oscillatorNode,
  noiseNode,
  geigerNode,
  samplerNode,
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
  v2AsV1(outputNode),
  v2AsV1(trackInNode),
  v2AsV1(trackOutNode),
  panNode,
  widthNode,
  stereoReverbNode,
  pingPongNode,
  monoSumNode,
  v2AsV1(returnInNode),
  v2AsV1(masterInNode),
  v2AsV1(groupInNode),
  v2AsV1(sendNode),
  v2AsV1(trackAudioNode),
  v2AsV1(controlNode, { controlPorts: ['out'] }),
  v2AsV1(xyPadNode, { controlPorts: ['x', 'y'] }),
  v2AsV1(switchNode, { controlPorts: ['out'] }),
  v2AsV1(selectorNode, { controlPorts: ['out'] }),
  v2AsV1(ledNode, { controlPorts: ['in'] }),
  v2AsV1(displayNode, { controlPorts: ['in'] }),
  v2AsV1(barNode, { controlPorts: ['in'] }),
  v2AsV1(addNode),
  v2AsV1(multiplyNode),
  v2AsV1(invertNode),
  v2AsV1(minNode),
  v2AsV1(maxNode),
  v2AsV1(clampNode),
  v2AsV1(mapRangeNode),
  v2AsV1(quantizeNode),
  v2AsV1(smoothNode),
  v2AsV1(mixNode),
  v2AsV1(compareNode),
  v2AsV1(midiToHzNode),
  v2AsV1(hzToMidiNode),
  v2AsV1(subtractNode),
  v2AsV1(divideNode),
  v2AsV1(absNode),
  v2AsV1(constantNode),
  v2AsV1(semitonesToRatioNode),
  v2AsV1(ratioToSemitonesNode),
  v2AsV1(dbToGainNode),
  v2AsV1(gainToDbNode),
  v2AsV1(hzToMsNode),
  v2AsV1(msToHzNode),
  v2AsV1(sampleHoldNode),
  v2AsV1(schmittNode),
  v2AsV1(edgeNode),
  v2AsV1(flipFlopNode),
  v2AsV1(counterNode),
  v2AsV1(clockNode),
  v2AsV1(dividerNode),
  v2AsV1(controlDelayNode),
  v2AsV1(followerNode, { controlPorts: ['out'] }),
  v2AsV1(levelNode, { controlPorts: ['out'] }),
  v2AsV1(pitchNode, { controlPorts: ['frequency', 'confidence'] }),
]

/** Every node type, with the words that go with it (`node-docs.ts`) attached. */
export const nodeDefinitions: readonly NodeDefinition[] = plainDefinitions.map((definition) => documented(definition, nodeDocs[definition.type]))

const byType = new Map(nodeDefinitions.map((definition) => [definition.type, definition]))

export const findNodeDefinition = (type: string): NodeDefinition | undefined => byType.get(type)

export const requireNodeDefinition = (type: string): NodeDefinition => {
  const definition = byType.get(type)
  if (!definition) throw new Error(`Unknown node type: ${type}`)
  return definition
}

/**
 * The node types ported to Node API v2 (ADR-0005) while the engine PI's I1 lands in batches. The plan executor runs a type
 * listed here natively and every other one through the v1 adapter (`instrument/definitions.ts`). Steps 3 to 5 of I1 add
 * their ports here, and put the same node into `plainDefinitions` through `v2AsV1` (a ported node is written once, in v2,
 * and shown to the rest of the app as a v1 definition); step 9 makes the v2 definitions the registry.
 */
export const portedDefinitions: readonly NodeDefinitionV2[] = [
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
  switchNode,
  noteNode,
  midiCCNode,
  outputNode,
  trackOutNode,
  returnInNode,
  masterInNode,
  groupInNode,
  sendNode,
  trackAudioNode,
  trackInNode,
  controlNode,
  xyPadNode,
  selectorNode,
  ledNode,
  displayNode,
  barNode,
  followerNode,
  levelNode,
  pitchNode,
].map((definition) => documented(definition, nodeDocs[definition.type]))
