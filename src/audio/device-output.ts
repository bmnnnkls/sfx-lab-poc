/**
 * What the host asks of the device for the project's output layout (ADR-0006 rule 5), read against the Web Audio spec's
 * `AudioDestinationNode` section: the destination's `channelCount` "can be set to any value less than or equal to
 * `maxChannelCount`" (more throws an `IndexSizeError`), and its attributes govern how what arrives at its input is mixed:
 * `explicit` takes exactly `channelCount` channels, and `discrete` fills them in order and drops or zeroes the rest, where the
 * default `speakers` interpretation folds by the speaker rules. The worklet node has nothing wired into it, so only its
 * `outputChannelCount` matters there; the three attributes belong on the destination.
 */
export interface DeviceOutput {
  /** The worklet node's `outputChannelCount`: the layout's channels, or two where the device cannot take them. */
  readonly workletChannels: number
  /** What to set on `context.destination`; null leaves it as the browser made it (the fallback). */
  readonly destination: {
    readonly channelCount: number
    readonly channelCountMode: 'explicit'
    readonly channelInterpretation: 'discrete'
  } | null
  /** The device is known to have fewer channels than the request: the engine plays two and the destination stays at its default (`EngineStatus.outputDownmix`). */
  readonly outputDownmix: boolean
}

/**
 * The request for `requested` channels against a device whose destination reports `maxChannelCount`. In the PI the request is two.
 * A maximum that is missing, not a whole number or below one is not known, so the destination is left alone, as it was before
 * the host wrote to it at all, and no downmix is claimed; a known maximum below the request is the fallback. Only a maximum that takes the
 * request gets it written.
 */
export const chooseDeviceOutput = (requested: number, maxChannelCount: number | undefined): DeviceOutput => {
  const known = maxChannelCount !== undefined && Number.isInteger(maxChannelCount) && maxChannelCount >= 1
  if (!known) return { workletChannels: 2, destination: null, outputDownmix: false }
  if (maxChannelCount >= requested) {
    return { workletChannels: requested, destination: { channelCount: requested, channelCountMode: 'explicit', channelInterpretation: 'discrete' }, outputDownmix: false }
  }
  return { workletChannels: 2, destination: null, outputDownmix: true }
}
