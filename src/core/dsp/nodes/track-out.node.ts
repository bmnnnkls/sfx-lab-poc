import type { DspNodeV2, NodeDefinitionV2 } from '../types'

export const TRACK_OUT_TYPE = 'trackOut'

/** Where a track's insert graph ends: everything wired in is what the track sends on to the mix, which the engine reads. */
class TrackOut implements DspNodeV2 {
  reset(): void {}
  process(): void {}
}

export const trackOutNode: NodeDefinitionV2 = {
  type: TRACK_OUT_TYPE,
  label: 'Track out',
  // Two channels whatever reaches it (a mono signal heard in both), until I3a's layouts (ADR-0006).
  inputs: [{ id: 'in', label: 'In', kind: 'audio', carries: 'audio', channels: 2 }],
  outputs: [],
  params: [],
  sink: true,
  insertOnly: true,
  channels: 'layout',
  // What reaches it is the track's sound: never dormant (ADR-0008).
  sideEffects: true,
  create: () => new TrackOut(),
}
