import { describe, it, expect, vi } from 'vitest'
import { DEFAULT_SOUND, partInsert } from '@/audio/synth'
import { buildAmp } from '@/audio/amp'
import { guardPeaks } from '@/music/wav'
import { RECORDED } from '@shared/sounds'

vi.mock('@/audio/samples', () => ({ packInUse: (id: string) => RECORDED[id] }))

describe('rock signal paths', () => {
  it('keeps the amp on by default and uses only a gain trim for DI', () => {
    expect(DEFAULT_SOUND['distorted-guitar']).toBe('dist')
    expect(DEFAULT_SOUND['clean-guitar']).toBe('clean')
    expect(DEFAULT_SOUND.bass).toBe('bass')
    for (const sound of ['guitarDI', 'bassDI'] as const) {
      const out = {} as AudioNode
      const trim = { gain: { value: 1 }, connect: vi.fn() }
      const ctx = { createGain: () => trim } as unknown as BaseAudioContext
      expect(partInsert(ctx, sound, out)).toBe(trim)
      expect(trim.connect).toHaveBeenCalledWith(out)
      expect(trim.gain.value).toBeGreaterThan(0)
      expect(trim.gain.value).toBeLessThan(1)
    }
  })

  it('protects overlapping hits without moving the stereo image or changing quiet sections', () => {
    const l = new Float32Array(44100).fill(0.5)
    l[4409] = -1.8
    l[4410] = 1.3
    const r = l.map((v) => v * 0.5)
    guardPeaks([l, r], 44100)
    expect(l[0]).toBe(0.5)
    expect(l[4409]).toBeCloseTo(-1)
    expect(l.every((v, i) => Math.abs(v) <= 1 && r[i] === v * 0.5)).toBe(true)
    expect(l.at(-1)).toBeCloseTo(0.5, 5)
  })

  it.each(['clean', 'drive', 'dist'] as const)('keeps %s cabinet gain consistent at device and export rates', (amp) => {
    const magnitude = (sampleRate: number, hz: number) => {
      const node = () => ({ gain: {}, frequency: {}, Q: {}, threshold: {}, knee: {}, ratio: {}, attack: {}, release: {}, connect: (next: unknown) => next })
      const cab = { ...node(), normalize: true, buffer: null as AudioBuffer | null }
      const ctx = {
        sampleRate, createGain: node, createBiquadFilter: node, createWaveShaper: node, createDynamicsCompressor: node,
        createConvolver: () => cab,
        createBuffer: (_: number, length: number) => {
          const data = new Float32Array(length)
          return { getChannelData: () => data }
        }
      } as unknown as BaseAudioContext
      buildAmp(ctx, amp, {} as AudioNode)
      expect(cab.normalize).toBe(false)
      let re = 0, im = 0
      cab.buffer!.getChannelData(0).forEach((v, i) => {
        const phase = 2 * Math.PI * hz * i / sampleRate
        re += v * Math.cos(phase)
        im += v * Math.sin(phase)
      })
      return Math.hypot(re, im)
    }
    for (const hz of [110, 440, 3000]) {
      const reference = magnitude(44100, hz)
      expect(reference).toBeGreaterThan(0.1)
      for (const rate of [48000, 96000]) expect(magnitude(rate, hz) / reference).toBeCloseTo(1, 1)
    }
  })
})
