// The export panel in a window of its own, so it can sit next to a DAW.
import { BrowserWindow } from 'electron'
import type { ExportEvent, ExportWindowParams } from '@shared/api'

let win: BrowserWindow | null = null
let params: ExportWindowParams | null = null

export const exportParams = (): ExportWindowParams | null => params

export function openExportWindow(p: ExportWindowParams, options: Electron.BrowserWindowConstructorOptions, load: (win: BrowserWindow) => void): void {
  params = p
  if (win) { load(win); win.webContents.reload(); win.show(); win.focus(); return }
  // above other windows, so it stays in reach while the DAW has the screen
  win = new BrowserWindow({ ...options, width: 680, height: 800, minWidth: 560, minHeight: 420, alwaysOnTop: true, title: 'Export', autoHideMenuBar: true })
  win.removeMenu()
  win.once('ready-to-show', () => win?.show())
  win.on('page-title-updated', (e, title) => { if (!title.startsWith('Export')) e.preventDefault() })
  win.on('closed', () => { win = null; params = null })
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (e) => e.preventDefault())
  load(win)
}

export function closeExportWindow(projectId?: string): void {
  if (win && (!projectId || params?.projectId === projectId)) win.close()
}

export function pinExportWindow(on: boolean): void { win?.setAlwaysOnTop(on) }

/** Tell the panel that its song or the settings changed. */
export function exportChanged(projectId?: string): void {
  if (win && (!projectId || params?.projectId === projectId)) win.webContents.send('export:event', { type: 'changed' } satisfies ExportEvent)
}

/** Tell every window which file is being dragged, so dropping it back on Aurel does not import it. */
export function announceDrag(name: string): void {
  for (const w of BrowserWindow.getAllWindows()) w.webContents.send('export:event', { type: 'drag', name } satisfies ExportEvent)
}
