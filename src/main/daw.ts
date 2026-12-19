// Handing music to another program: notes on the MIDI clipboard, and files dragged out of the window.
import { app, clipboard, ClipboardItem, nativeImage, type WebContents } from 'electron'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'fs'
import { basename, join } from 'path'
import { fileName } from '@shared/fileName'
import { writeAtomic } from './store'
import { announceDrag } from './exportWindow'

/** The name FL Studio and other Windows DAWs register for notes on the clipboard. */
const MIDI_FORMAT = process.platform === 'darwin' ? 'public.midi-audio' : process.platform === 'win32' ? 'Standard MIDI File' : 'audio/midi'

export function copyMidi(data: Uint8Array): Promise<void> {
  return clipboard.write([new ClipboardItem({ [`electron application/osclipboard;format="${MIDI_FORMAT}"`]: new Blob([new Uint8Array(data)]) })])
}

// Windows refuses a drag without a picture: a plain gold tile until Aurel's own icon is loaded.
let icon = nativeImage.createFromBitmap(Buffer.alloc(32 * 32 * 4, Buffer.from([0x6f, 0xb4, 0xd8, 0xff])), { width: 32, height: 32 })
export function loadDragIcon(): void {
  void app.getFileIcon(process.execPath, { size: 'normal' }).then((i) => { if (!i.isEmpty()) icon = i }, () => {})
}

let drags = 0
/** MIDI is read when it is dropped, so the file can live in the temporary folder. */
export function dragMidi(from: WebContents, name: string, data: Uint8Array): void {
  const root = join(app.getPath('temp'), 'aurel-drag')
  if (!drags) rmSync(root, { recursive: true, force: true })
  const dir = join(root, String(++drags))
  mkdirSync(dir, { recursive: true })
  const file = join(dir, `${fileName(name)}.mid`)
  writeFileSync(file, data)
  announceDrag(basename(file))
  from.startDrag({ file, icon })
}

const rendered = new Set<string>()
/**
 * A DAW project points at the audio file instead of copying it. So it goes in the Music folder to
 * stay, and a new render never replaces one that a project may be using.
 */
export function saveAudio(song: string, name: string, wav: Uint8Array): string {
  const base = join(app.getPath('music'), 'Aurel', fileName(song), fileName(name))
  let path = `${base}.wav`
  for (let n = 2; existsSync(path); n++) path = `${base} ${n}.wav`
  writeAtomic(path, wav)
  rendered.add(path)
  return path
}

/** Only files rendered in this session can be dragged out. */
export function dragAudio(from: WebContents, path: string): void {
  if (!rendered.has(path) || !existsSync(path)) return
  announceDrag(basename(path))
  from.startDrag({ file: path, icon })
}
