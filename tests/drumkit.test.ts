import { describe, it, expect } from 'vitest'
import { attackEnergy, bySoftness, pickTake, roll } from '../src/renderer/src/audio/drumKit'

const fake = (amp: number, n = 4410) => {
  const d = new Float32Array(n).fill(amp)
  return { numberOfChannels: 1, sampleRate: 44100, getChannelData: () => d }
}

describe('drum kit take choice', () => {
  it('measures energy and orders takes soft to loud whatever the file order', () => {
    expect(attackEnergy(fake(0.5))).toBeGreaterThan(attackEnergy(fake(0.1)))
    const takes = [0.6, 0.1, 0.9, 0.3].map((a) => ({ buf: fake(a), a }))
    expect(bySoftness(takes).map((t) => t.a)).toEqual([0.1, 0.3, 0.6, 0.9])
    expect(bySoftness(takes)).toBe(bySoftness(takes)) // cached
  })

  it('chooses between adjacent layers and rises with velocity', () => {
    const count = 8
    let s = 1
    for (let v = 0.02; v <= 1; v += 0.02) {
      let hi = -1, lo = 99
      for (let k = 0; k < 200; k++) {
        const [r1, a] = roll(s), [r2, b] = roll(a); s = b
        const i = pickTake(count, v, r1, r2, -1)
        hi = Math.max(hi, i); lo = Math.min(lo, i)
      }
      const x = Math.pow(v, 1.15) * (count - 1)
      expect(hi).toBeLessThanOrEqual(Math.ceil(x))
      expect(lo).toBeGreaterThanOrEqual(Math.floor(x))
    }
    expect(pickTake(8, 0.05, 0.99, 0.99, -1)).toBeLessThan(pickTake(8, 0.95, 0, 0, -1))
  })

  it('limits repeated takes in a roll at full velocity', () => {
    let s = 7, last = -1, repeats = 0
    for (let k = 0; k < 400; k++) {
      const [r1, a] = roll(s), [r2, b] = roll(a); s = b
      const i = pickTake(4, 1, r1, r2, last)
      if (i === last) repeats++
      last = i
    }
    expect(repeats).toBeLessThan(400 * 0.4) // would be all 400 with a fixed top take
  })

  it('handles one take and is deterministic', () => {
    expect(pickTake(1, 0.7, 0.5, 0.5, 0)).toBe(0)
    expect(roll(42)).toEqual(roll(42))
  })
})
