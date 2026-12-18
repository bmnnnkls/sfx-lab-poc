import type { DspNode, NodeDefinition } from '../types'

export const TRACK_OUT_TYPE = 'trackOut'

/** Where a track's insert graph ends: everything wired in is what the track sends on to the mix, which the engine reads. */
class TrackOut implements DspNode {
  reset(): void {}
  process(): void {}
}

export const trackOutNode: NodeDefinition = {
  type: TRACK_OUT_TYPE,
  label: 'Track out',
  // The graph's layout, whatever reaches it (`ChannelEnds.output`, two for a stereo track, return, group bus or master): a mono
  // signal is heard in every channel and a wider one is downmixed by the table (ADR-0006 rules 3 and 5).
  inputs: [{ id: 'in', label: 'In', kind: 'audio', carries: 'audio' }],
  outputs: [],
  params: [],
  sink: true,
  insertOnly: true,
  channels: 'layout',
  // What reaches it is the track's sound: never dormant (ADR-0008).
  sideEffects: true,
  create: () => new TrackOut(),
}
