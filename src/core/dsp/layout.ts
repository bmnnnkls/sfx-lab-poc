/**
 * The channel layout of a signal (ADR-0006). The model has room for more (`quad`, `5.1`, `7.1`, `ambix(order)`,
 * `discrete(N)`); until the engine PI's I3a only these two can be chosen.
 */
export type Layout = 'mono' | 'stereo'
