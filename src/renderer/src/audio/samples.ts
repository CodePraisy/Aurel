import { packFor, customId, RECORDED, type SampleFile } from '@shared/sounds'
import { customSound, onCustomSoundsChanged } from './custom'
import { api } from '@/lib/api'
import { drumPiece } from '@/music/theory'

type State = 'missing' | 'loading' | 'ready'
/** One recording, and the gain that brings it to its pack's common loudness. */
interface Take { buf: AudioBuffer; level: number }
/** The recordings of one note played one way, from soft to loud; each layer holds alternate takes. */
interface Zone { note: number; layers: Take[][]; next: number }
interface Bank { sustain: Zone[]; staccato: Zone[]; drums: Map<string, Take[]>; next: Map<string, number> }

const banks = new Map<string, Bank>() // by pack
const bankLoads = new Map<string, Promise<Bank>>()
const using = new Map<string, string>() // sound -> the pack it plays from
const states = new Map<string, State>()
const loading = new Map<string, Promise<boolean>>()
const listeners = new Set<() => void>()
let decoder: OfflineAudioContext | null = null

export function onPacksChanged(fn: () => void): () => void { listeners.add(fn); return () => listeners.delete(fn) }
const emit = () => listeners.forEach((f) => f())

export function packState(id: string): State { return states.get(id) ?? 'missing' }
export function packReady(id: string): boolean { return states.get(id) === 'ready' }
/** The pack a sound plays from now: the recorded instrument, or the older set until that is downloaded. */
export function packInUse(sound: string): string | null { return packReady(sound) ? using.get(sound) ?? null : null }

const MAX_SECONDS: Record<string, number> = { eguitar: 9, growly: 6, kit: 5 }

/**
 * Tidy a recording: start exactly at the attack (some have up to 50 ms of silence, which would play
 * late), drop the long tail nobody hears, and measure its loudness.
 */
function prepare(buf: AudioBuffer, pack: string): Take {
  const sr = buf.sampleRate
  const chans = Array.from({ length: buf.numberOfChannels }, (_, c) => buf.getChannelData(c))
  let peak = 0
  for (const d of chans) for (let i = 0; i < d.length; i++) { const a = Math.abs(d[i]); if (a > peak) peak = a }
  let on = 0
  while (on < buf.length - 1 && !chans.some((d) => Math.abs(d[on]) > peak * 0.04)) on++
  on = Math.max(0, on - Math.round(sr * 0.0015))
  const len = Math.min(buf.length - on, Math.round(sr * (MAX_SECONDS[pack] ?? 8)))
  const out = new AudioBuffer({ length: len, numberOfChannels: chans.length, sampleRate: sr })
  const fadeIn = Math.round(sr * 0.0008), fadeOut = Math.max(1, Math.min(len >> 2, Math.round(sr * 0.6)))
  const window = Math.min(len, Math.round(sr * 0.25))
  let sum = 0
  chans.forEach((d, c) => {
    const o = out.getChannelData(c)
    for (let i = 0; i < len; i++) o[i] = d[on + i] * Math.min(1, i / fadeIn, (len - i) / fadeOut)
    for (let i = 0; i < window; i++) sum += o[i] * o[i]
  })
  const rms = Math.sqrt(sum / (window * chans.length))
  // drums are matched by peak: soft and hard hits then differ in tone, and the velocity sets the loudness
  return { buf: out, level: pack === 'kit' ? 0.8 / (peak || 1) : 0.16 / (rms || 1) }
}

async function loadBank(pack: string, files: SampleFile[], url: (file: string) => string, recorded: boolean): Promise<Bank> {
  decoder ??= new OfflineAudioContext(2, 1, 44100)
  const takes = new Map<SampleFile, Take>()
  const queue = [...files]
  await Promise.all(Array.from({ length: 8 }, async () => {
    for (let f = queue.shift(); f; f = queue.shift()) {
      const r = await fetch(url(f.file))
      if (!r.ok) throw new Error('missing')
      const buf = await decoder!.decodeAudioData(await r.arrayBuffer())
      takes.set(f, recorded ? prepare(buf, pack) : { buf, level: 1 })
    }
  }))
  const bank: Bank = { sustain: [], staccato: [], drums: new Map(), next: new Map() }
  // in the order of the list, whatever order they arrived in
  for (const f of files) {
    const take = takes.get(f)!
    if (f.piece) { bank.drums.set(f.piece, [...(bank.drums.get(f.piece) ?? []), take]); continue }
    const zones = f.art === 'staccato' ? bank.staccato : bank.sustain
    let z = zones.find((x) => x.note === f.note)
    if (!z) { z = { note: f.note, layers: [], next: 0 }; zones.push(z) }
    ;(z.layers[f.layer ?? 0] ??= []).push(take)
  }
  return bank
}

/** Decode a downloaded pack into memory. Resolves false if files are missing on disk. */
export function loadPack(id: string): Promise<boolean> {
  if (states.get(id) === 'ready') return Promise.resolve(true)
  if (states.get(id) === 'missing') return Promise.resolve(false) // not downloaded; retried after resetMissing()
  const pending = loading.get(id)
  if (pending) return pending
  const own = customSound(id)
  if (!own && !packFor(RECORDED[id] ?? id)) return Promise.resolve(false)
  states.set(id, 'loading')
  const p = (async () => {
    try {
      let pack = id
      if (!own) {
        const status = await api.sounds.status()
        // the recorded instrument first; until it is downloaded, the older set if this computer has it
        const found = [RECORDED[id], id].find((x) => x && status.find((s) => s.id === x)?.ready)
        if (!found) throw new Error('not downloaded')
        pack = found
      }
      if (!banks.has(pack)) {
        // several sounds can share one pack: load it once
        let load = bankLoads.get(pack)
        if (!load) {
          const files = own ? own.samples.map((s): SampleFile => ({ note: s.note, file: s.file, url: '' })) : packFor(pack)!.files
          load = loadBank(pack, files, (file) => (own ? api.sounds.customUrl(customId(id)!, file) : api.sounds.url(pack, file)), Object.values(RECORDED).includes(pack))
          bankLoads.set(pack, load)
        }
        try { banks.set(pack, await load) } finally { bankLoads.delete(pack) }
      }
      using.set(id, pack)
      states.set(id, 'ready')
      emit()
      return true
    } catch {
      states.set(id, 'missing')
      return false
    } finally {
      loading.delete(id)
    }
  })()
  loading.set(id, p)
  return p
}

// Your own instruments reload when their samples change.
onCustomSoundsChanged((ids) => {
  for (const id of ids) { banks.delete(id); bankLoads.delete(id); using.delete(id); states.delete(id); loading.delete(id) }
  emit()
})

/** Forget loaded state (after a download finishes) so packs are re-read from disk. */
export function resetMissing(): void {
  for (const [k, v] of states) if (v === 'missing' || (v === 'ready' && RECORDED[k] && using.get(k) !== RECORDED[k])) states.delete(k)
}

const RELEASE: Record<string, number> = { piano: 0.35, epiano: 0.3, organ: 0.08, steel: 0.18, nylon: 0.18, clean: 0.15, drive: 0.12, dist: 0.12, bass: 0.12, synthbass: 0.1, voice: 0.4, strings: 0.35, brass: 0.15, reed: 0.12, lead: 0.15, pad: 0.8, drums: 0.05 }
const LEVEL: Record<string, number> = { piano: 1.25, drums: 1.1, bass: 1.1 }

export interface SampleHit { src: AudioBufferSourceNode; gain: GainNode; end: number }
export interface SampleOpts { palmMute?: boolean; legato?: boolean; staccato?: boolean; dead?: boolean }

interface KitHit { piece: string; gain: number; rate: number }
const hit = (piece: string, gain: number, rate = 1): KitHit => ({ piece, gain, rate })
const SNARE = hit('snare', 0.95)
/** Which recordings play each General MIDI drum, how loud it sits in the kit, and its pitch against the recording. */
const KIT: Record<number, KitHit> = {
  35: hit('kick', 1.05), 36: hit('kick', 1.05), 37: hit('snare', 0.5, 1.25), 38: SNARE, 40: SNARE,
  42: hit('hhClosed', 0.42), 44: hit('hhClosed', 0.26, 0.94), 46: hit('hhOpen', 0.4),
  49: hit('crashL', 0.62), 57: hit('crashR', 0.62), 55: hit('crashR', 0.5, 1.45), 52: hit('china', 0.55),
  51: hit('ride', 0.45), 59: hit('ride', 0.45), 53: hit('rideBell', 0.5),
  48: hit('tom1', 0.85), 50: hit('tom1', 0.85), 45: hit('tom2', 0.85), 47: hit('tom2', 0.85), 43: hit('tom3', 0.9), 41: hit('tom4', 0.95)
}

/** The open hi-hat still ringing on each part, so a closed one can stop it as the pedal does. */
const ringing = new WeakMap<AudioNode, { gain: GainNode; end: number }>()

function playKit(ctx: BaseAudioContext, dest: AudioNode, bank: Bank, midi: number, when: number, v: number): SampleHit | null {
  const k = KIT[midi] ?? KIT[drumPiece(midi).midi] ?? SNARE
  const takes = bank.drums.get(k.piece)
  if (!takes?.length) return null
  // takes run from soft to loud: choose by velocity, alternating with the next one so rolls do not repeat a single hit
  const n = bank.next.get(k.piece) ?? 0
  bank.next.set(k.piece, n + 1)
  const want = Math.floor(Math.pow(v, 1.25) * (takes.length - 1)) + (n % 2 && takes.length > 2 ? 1 : 0)
  const take = takes[Math.max(0, Math.min(takes.length - 1, want))]
  const src = ctx.createBufferSource()
  src.buffer = take.buf
  const rate = k.rate * (1 + (((n * 7) % 5) - 2) * 0.0025)
  src.playbackRate.value = rate
  const g = ctx.createGain()
  g.gain.setValueAtTime(take.level * k.gain * Math.pow(v, 1.45), when)
  src.connect(g).connect(dest)
  const end = when + take.buf.duration / rate
  src.start(when)
  src.stop(end)
  if (k.piece === 'hhClosed' || k.piece === 'hhOpen') {
    const open = ringing.get(dest)
    if (open && open.end > when) open.gain.gain.setTargetAtTime(0, when, 0.018)
    if (k.piece === 'hhOpen') ringing.set(dest, { gain: g, end })
    else ringing.delete(dest)
  }
  return { src, gain: g, end }
}

function nearest(zones: Zone[], pitch: number): Zone | undefined {
  let best: Zone | undefined
  for (const z of zones) if (!best || Math.abs(z.note - pitch) < Math.abs(best.note - pitch)) best = z
  return best
}

/** Play the nearest sample, re-pitched. Returns null when the pack (or a drum piece) isn't available. */
export function playSample(ctx: BaseAudioContext, dest: AudioNode, sound: string, pitch: number, when: number, dur: number, vel: number, opts: SampleOpts): SampleHit | null {
  const pack = using.get(sound)
  const bank = pack ? banks.get(pack) : undefined
  if (!bank) return null
  const v = Math.max(1, Math.min(127, vel)) / 127
  if (pack === 'kit') return playKit(ctx, dest, bank, pitch, when, v)
  return pack === RECORDED[sound] ? playString(ctx, dest, bank, pitch, when, dur, v, opts) : playPlain(ctx, dest, bank, sound, pitch, when, dur, v, opts)
}

/** A recorded guitar or bass string, on its way into the amp. */
function playString(ctx: BaseAudioContext, dest: AudioNode, bank: Bank, pitch: number, when: number, dur: number, v: number, o: SampleOpts): SampleHit | null {
  const short = !!(o.staccato || o.dead) && bank.staccato.length > 0
  const zone = nearest(short ? bank.staccato : bank.sustain, pitch)
  if (!zone) return null
  const layers = zone.layers.filter(Boolean)
  const takes = layers[v < 0.62 ? 0 : layers.length - 1]
  const take = takes[zone.next++ % takes.length]
  const rate = Math.pow(2, (pitch - zone.note) / 12)
  const src = ctx.createBufferSource()
  src.buffer = take.buf
  src.playbackRate.value = rate
  let head: AudioNode = src
  const through = (type: BiquadFilterType, f: number) => {
    const n = ctx.createBiquadFilter()
    n.type = type
    n.frequency.value = f
    head.connect(n)
    head = n
    return n
  }
  if (o.dead) { through('highpass', 140); through('lowpass', 1500) }
  else if (o.palmMute) through('lowpass', 2600).frequency.setTargetAtTime(420, when + 0.004, 0.05) // the palm damps the upper harmonics first
  else if (v < 0.75) through('lowpass', 2200 + v * 7000) // a softer stroke is a darker one
  const g = ctx.createGain()
  head.connect(g).connect(dest)

  const peak = take.level * Math.pow(v, 1.1) * (o.legato ? 0.8 : o.palmMute ? 1.25 : 1)
  // hammer-ons and slides arrive without a new pick stroke
  const skip = o.legato ? Math.min(0.045, take.buf.duration / 4) : 0
  if (skip) { g.gain.setValueAtTime(0, when); g.gain.linearRampToValueAtTime(peak, when + 0.012) } else g.gain.setValueAtTime(peak, when)
  const natural = (take.buf.duration - skip) / rate
  const length = Math.min(natural, Math.max(0.013, o.dead ? Math.min(dur, 0.05) : o.staccato && !short ? dur * 0.5 : dur))
  const end = when + length
  const rel = o.dead || o.palmMute ? 0.05 : 0.11
  if (o.palmMute) g.gain.setTargetAtTime(0, when + 0.02, 0.13)
  else if (length < natural) g.gain.setValueAtTime(peak, end)
  if (length < natural) g.gain.setTargetAtTime(0, end, rel / 4)
  src.start(when, skip)
  src.stop(Math.min(when + natural, end + rel + 0.05))
  return { src, gain: g, end: end + rel }
}

/** The General MIDI sets, the piano and the user's own instruments: one recording per note. */
function playPlain(ctx: BaseAudioContext, dest: AudioNode, bank: Bank, sound: string, pitch: number, when: number, dur: number, v: number, opts: SampleOpts): SampleHit | null {
  const piece = sound === 'drums' ? drumPiece(pitch) : null
  const zone = piece ? bank.sustain.find((z) => z.note === (piece.id === 'hhPedal' ? 42 : piece.midi)) : nearest(bank.sustain, pitch)
  const takes = zone?.layers[0]
  if (!zone || !takes) return null
  const buf = takes[zone.next++ % takes.length].buf
  const rate = piece ? 1 : Math.pow(2, (pitch - zone.note) / 12)
  const src = ctx.createBufferSource()
  src.buffer = buf
  src.playbackRate.value = rate
  const g = ctx.createGain()
  const peak = Math.pow(v, 1.5) * 0.85 * (LEVEL[sound] ?? 1) * (opts.legato ? 0.7 : 1) * (piece?.id === 'hhPedal' ? 0.5 : 1)
  const damped = opts.palmMute || opts.dead
  let head: AudioNode = src
  if (sound === 'piano' || damped) {
    const lp = ctx.createBiquadFilter()
    lp.type = 'lowpass'
    lp.frequency.value = damped ? 1100 : 1800 + v * v * 16000
    head.connect(lp)
    head = lp
  }
  head.connect(g).connect(dest)
  g.gain.setValueAtTime(peak, when)
  const natural = buf.duration / rate
  const length = piece ? natural : Math.min(natural, damped ? Math.min(dur, opts.dead ? 0.06 : 0.2) : opts.staccato ? Math.max(0.06, dur * 0.5) : dur)
  const rel = damped ? 0.05 : RELEASE[sound] ?? 0.15
  const end = when + length
  if (end < when + natural) {
    g.gain.setValueAtTime(peak, end)
    g.gain.setTargetAtTime(0, end, rel / 4)
  }
  src.start(when)
  src.stop(Math.min(when + natural, end + rel + 0.05))
  return { src, gain: g, end: end + rel }
}
