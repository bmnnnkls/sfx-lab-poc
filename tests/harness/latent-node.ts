import type { NodeDefinition, ParamSpec } from '../../src/core/dsp'

/*
 * A test node with a latency (no shipped node declares one, ADR-0005 `latencySamples`): a pure delay of `LATENT_FRAMES` frames per
 * channel, with a switch and the bypass pair `in`→`out`, its latency and its tail declared, so bypassed it passes its input as late as
 * it does when it runs (ADR-0008 rule 2). The allocation probe's `scene/switch-bypass` switches one, so the bypass's line is probed;
 * the files that build that scene add it to the registry with `vi.mock` of `src/core/dsp/registry` (`withLatentNode`).
 */

export const LATENT_TYPE = 'latent64'
export const LATENT_FRAMES = 64

/** The definition, with the registry's `active` spec (passed in: the registry is mocked while it loads). */
export const latentNode = (active: ParamSpec): NodeDefinition => ({
  type: LATENT_TYPE,
  label: 'Latent',
  inputs: [{ id: 'in', label: 'In', kind: 'audio', carries: 'audio' }],
  outputs: [{ id: 'out', label: 'Out', kind: 'audio', carries: 'audio' }],
  params: [active],
  channels: 'lift',
  bypass: [{ input: 'in', output: 'out' }],
  latencySamples: () => LATENT_FRAMES,
  tailSeconds: (setup) => LATENT_FRAMES / setup.sampleRate,
  create: () => {
    const ring = new Float32Array(LATENT_FRAMES)
    let at = 0
    return {
      reset: () => {
        ring.fill(0)
        at = 0
      },
      process: (ctx, io) => {
        const input = io.inputs[0]?.[0]
        const output = io.outputs[0]?.[0] as Float32Array
        for (let i = 0; i < ctx.frames; i++) {
          output[i] = ring[at] as number
          ring[at] = input === undefined ? 0 : (input[i] as number)
          at = (at + 1) % LATENT_FRAMES
        }
      },
    }
  },
})

/** The registry module with the latent node added: what a `vi.mock` of `src/core/dsp/registry` returns in a file that builds the scene. */
export const withLatentNode = <T extends { findNodeDefinition: (type: string) => NodeDefinition | undefined; requireNodeDefinition: (type: string) => NodeDefinition }>(original: T, active: ParamSpec): T => {
  const latent = latentNode(active)
  return {
    ...original,
    findNodeDefinition: (type: string) => (type === LATENT_TYPE ? latent : original.findNodeDefinition(type)),
    requireNodeDefinition: (type: string) => (type === LATENT_TYPE ? latent : original.requireNodeDefinition(type)),
  }
}
