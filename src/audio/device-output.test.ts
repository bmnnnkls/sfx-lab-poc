import { expect, it } from 'vitest'
import { chooseDeviceOutput } from './device-output'

it('asks the destination for the layout’s channels, explicit and discrete, when the device has them', () => {
  expect(chooseDeviceOutput(2, 2)).toEqual({
    workletChannels: 2,
    destination: { channelCount: 2, channelCountMode: 'explicit', channelInterpretation: 'discrete' },
    outputDownmix: false,
  })
  expect(chooseDeviceOutput(2, 8).outputDownmix).toBe(false)
  expect(chooseDeviceOutput(6, 8)).toMatchObject({ workletChannels: 6, destination: { channelCount: 6 }, outputDownmix: false })
})

it('falls back to two channels and says so when a known maxChannelCount is below the request, leaving the destination alone', () => {
  expect(chooseDeviceOutput(6, 2)).toEqual({ workletChannels: 2, destination: null, outputDownmix: true })
  expect(chooseDeviceOutput(2, 1)).toEqual({ workletChannels: 2, destination: null, outputDownmix: true })
})

it('leaves the destination alone, and claims no downmix, when maxChannelCount is 0, NaN or missing', () => {
  for (const max of [0, Number.NaN, undefined]) expect(chooseDeviceOutput(2, max), String(max)).toEqual({ workletChannels: 2, destination: null, outputDownmix: false })
})
