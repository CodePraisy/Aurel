/** A name Windows accepts for a file or folder. */
export function fileName(name: string): string {
  const s = [...name].map((c) => (c < ' ' || '\\/:*?"<>|'.includes(c) ? '_' : c)).join('').slice(0, 100).replace(/[. ]+$/, '').trim()
  return /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(s) ? `_${s}` : s || 'Untitled'
}
