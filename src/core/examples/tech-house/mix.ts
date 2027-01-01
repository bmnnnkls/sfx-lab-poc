import type { ModuleLibrary, Patch } from '../../patch'
import { type NodeSpec, knob, meter, octaves, patchOf, readout, toggle, useModule } from '../builder'
import { KICK_DUCK } from './modules'

/**
 * The effects graphs of "Low Light": what sits between each track's sound and its fader (the insert graphs), the three return
 * tracks the sends go to, and the master. All of them are ordinary graphs, so each has a Graph | Panel switch in the Effects tab.
 */

const duckUse = (depth: number, release = 150): NodeSpec => useModule('duck', KICK_DUCK, { 'depth:value': depth, 'release:value': release }, 'Duck')

/** Track in -> kick duck -> Track out: the sound dips under every kick. */
export const duckFx = (modules: ModuleLibrary, depth: number, release?: number): Patch =>
  patchOf([{ id: 'in', type: 'trackIn' }, duckUse(depth, release), { id: 'out', type: 'trackOut' }], ['in.out>duck.vca:in', 'duck.vca:out>out.in'], { prefix: 'fx_', modules })

/** The same, with a high-pass first: the stab and the arp keep out of the bass's room. */
export const duckHighpassFx = (modules: ModuleLibrary, depth: number, cutoff: number, release?: number): Patch =>
  patchOf(
    [
      { id: 'in', type: 'trackIn' },
      { id: 'hp', type: 'filter', name: 'Low cut', params: { mode: 1, cutoff, res: 0.2857142857142857 } },
      duckUse(depth, release),
      { id: 'out', type: 'trackOut' },
      knob('low', 'Low cut', { value: cutoff, min: 20, max: 1200, unit: 'Hz', curve: 'log' }),
    ],
    ['in.out>hp.in', 'low.out>hp.param:cutoff', 'hp.out>duck.vca:in', 'duck.vca:out>out.in'],
    { prefix: 'fx_', modules },
  )

/** The drone: a slow auto-pan (a Perlin wander into a Pan node, its depth on the panel) spreads a mono voice over the stereo field, then the duck. */
export const droneFx = (modules: ModuleLibrary): Patch =>
  patchOf(
    [
      { id: 'in', type: 'trackIn' },
      { id: 'drift', type: 'perlin', name: 'Wander', params: { rate: 0.11, octaves: 2, persistence: 0.4, depth: 1, seed: 13 } },
      { id: 'pan', type: 'pan', name: 'Auto-pan' },
      duckUse(0.85, 220),
      { id: 'out', type: 'trackOut' },
      knob('width', 'Auto-pan', { value: 0.55, min: 0, max: 1 }),
    ],
    ['in.out>pan.in', 'width.out>drift.param:depth', 'drift.out>pan.param:pan', 'pan.out>duck.vca:in', 'duck.vca:out>out.in'],
    { prefix: 'fx_', modules },
  )

/** A return: Return in -> high-pass (keeps the mud out) -> Reverb, a room on each side (Spread 1) -> Track out. */
export const roomReturn = (): Patch =>
  patchOf(
    [
      { id: 'in', type: 'returnIn' },
      { id: 'hp', type: 'filter', name: 'Low cut', channels: 2, params: { mode: 1, cutoff: 260, res: 0.2857142857142857 } },
      { id: 'verb', type: 'reverb', name: 'Room', params: { size: 0.42, damping: 0.55, predelay: 0.012, mix: 1, spread: 1 } },
      { id: 'out', type: 'trackOut' },
      knob('size', 'Size', { value: 0.42, min: 0.05, max: 0.95 }),
      knob('damp', 'Damping', { value: 0.55, min: 0, max: 1 }),
      knob('low', 'Low cut', { value: 260, min: 40, max: 1200, unit: 'Hz', curve: 'log' }),
    ],
    ['in.out>hp.in', 'low.out>hp.param:cutoff', 'hp.out>verb.in', 'size.out>verb.param:size', 'damp.out>verb.param:damping', 'verb.out>out.in'],
    { prefix: 'fx_' },
  )

/**
 * The dub echo: a ping-pong delay at a dotted eighth (Time in beats, synced to the tempo, so it stays a dotted eighth at any BPM),
 * darkened, ducked under the kick. Hold Throw and the feedback rises to 0.9, so what is in the echo builds instead of dying away.
 */
export const echoReturn = (modules: ModuleLibrary): Patch =>
  patchOf(
    [
      { id: 'in', type: 'returnIn' },
      { id: 'delay', type: 'pingPong', name: 'Dotted eighth', params: { time: 0.75, feedback: 0.52, mix: 1, sync: 1, division: 8 } },
      { id: 'tone', type: 'filter', name: 'Darken', channels: 2, params: { mode: 0, cutoff: 3400, res: 0.2857142857142857 } },
      { id: 'hp', type: 'filter', name: 'Low cut', channels: 2, params: { mode: 1, cutoff: 320, res: 0.2857142857142857 } },
      duckUse(0.45, 180),
      { id: 'out', type: 'trackOut' },
      knob('time', 'Time', { value: 0.75, min: 0.125, max: 2, step: 0.125, unit: 'beats' }),
      knob('feedback', 'Feedback', { value: 0.52, min: 0, max: 0.88 }),
      toggle('throw', 'Throw (hold)', { mode: 'momentary' }),
      { id: 'throwTo', type: 'mix', name: 'Feedback, or the throw', params: { b: 0.9 } },
      knob('dark', 'Darken', { value: 3400, min: 600, max: 12000, unit: 'Hz', curve: 'log' }),
    ],
    ['in.out>delay.in', 'time.out>delay.param:time', 'feedback.out>throwTo.a', 'throw.out>throwTo.t', 'throwTo.out>delay.param:feedback', 'delay.out>tone.in', 'dark.out>tone.param:cutoff', 'tone.out>hp.in', 'hp.out>duck.vca:in', 'duck.vca:out>out.in'],
    { prefix: 'fx_', modules },
  )

/** The hall: a long, dark reverb for the drone and the breakdown, a room on each side (Spread 1). */
export const hallReturn = (): Patch =>
  patchOf(
    [
      { id: 'in', type: 'returnIn' },
      { id: 'verb', type: 'reverb', name: 'Hall', params: { size: 0.88, damping: 0.5, predelay: 0.03, mix: 1, spread: 1 } },
      { id: 'tone', type: 'filter', name: 'Darken', channels: 2, params: { mode: 0, cutoff: 5200, res: 0.2857142857142857 } },
      { id: 'out', type: 'trackOut' },
      knob('size', 'Size', { value: 0.88, min: 0.3, max: 0.98 }),
      knob('damp', 'Damping', { value: 0.5, min: 0, max: 1 }),
      knob('dark', 'Darken', { value: 5200, min: 800, max: 14000, unit: 'Hz', curve: 'log' }),
    ],
    ['in.out>verb.in', 'size.out>verb.param:size', 'damp.out>verb.param:damping', 'verb.out>tone.in', 'dark.out>tone.param:cutoff', 'tone.out>out.in'],
    { prefix: 'fx_' },
  )

/**
 * The master: a Cut button (hold it to mute the mix, let go on the beat), and one slider turns a DJ filter (left of centre it closes a
 * low-pass down, right of centre it opens a high-pass up; the middle leaves the sound alone), a knob sets the stereo width, and the
 * output level is read out in decibels. The slider is the whole filter: both routes come from the `dj` slider, with positive depths.
 * The low-pass rests at 20 kHz, the top of its knob, so only negative slider values move it (down); the high-pass rests at 20 Hz, the
 * bottom of its knob, so only positive ones move it (up). The clamp at the knob's ends does the rest.
 */
export const masterGraph = (): Patch =>
  patchOf(
    [
      { id: 'in', type: 'masterIn' },
      knob('dj', 'DJ filter', { value: 0, min: -1, max: 1, step: 0.01, display: 'slider-horizontal', size: 'L' }),
      { id: 'lp', type: 'filter', name: 'DJ low-pass', channels: 2, params: { mode: 0, cutoff: 20000, res: 0.5454545454545454 } },
      { id: 'hp', type: 'filter', name: 'DJ high-pass', channels: 2, params: { mode: 1, cutoff: 20, res: 0.5454545454545454 } },
      { id: 'wide', type: 'width', name: 'Width', params: { width: 1.12 } },
      { id: 'cutGlide', type: 'smooth', name: 'Glide (a few ms)', params: { mode: 0, time: 0.012 } },
      { id: 'cutVca', type: 'gain', name: 'Cut', channels: 2 },
      { id: 'out', type: 'trackOut' },
      knob('stereo', 'Width', { value: 1.12, min: 0, max: 2 }),
      toggle('cut', 'Cut (hold)', { mode: 'momentary', offValue: 1, onValue: 0 }),
      { id: 'mono', type: 'downmix' },
      { id: 'level', type: 'level', name: 'Output level', params: { mode: 1, time: 300 } },
      readout('dB', 'Level', { decimals: 1, unit: 'dB' }),
      meter('bars', 'Meter', -36, 0),
    ],
    [
      'in.out>lp.in',
      // Down to 180 Hz at the far left, up to 3200 Hz at the far right.
      `dj.out>lp.param:cutoff@${octaves(Math.log2(20000 / 180))}`,
      'lp.out>hp.in',
      `dj.out>hp.param:cutoff@${octaves(Math.log2(3200 / 20))}`,
      'hp.out>wide.in',
      'stereo.out>wide.param:width',
      'wide.out>cutVca.in',
      'cut.out>cutGlide.in',
      'cutGlide.out>cutVca.cv',
      'cutVca.out>out.in',
      'cutVca.out>mono.in',
      'mono.out>level.in',
      'level.out>dB.in',
      'level.out>bars.in',
    ],
    { prefix: 'master_' },
  )
