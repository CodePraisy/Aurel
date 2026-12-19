import type { Settings } from '@shared/types'
import { player } from '@/audio/player'

/** Sound and appearance settings, the same in every window. */
export function applySettings(settings: Settings): void {
  player.configure({ sampleRate: settings.sampleRate, bufferSize: settings.bufferSize, sinkId: settings.outputDevice, volume: settings.masterVolume, fxDefaults: settings.fxDefaults, effectTails: settings.effectTails, customSounds: settings.customSounds, soundSwaps: settings.soundSwaps, vstInstruments: settings.vstInstruments })
  const r = document.documentElement
  r.style.zoom = String(settings.uiScale || 1)
  r.dataset.theme = settings.theme
  r.dataset.accent = settings.theme === 'sakura' ? '' : settings.accent
}
