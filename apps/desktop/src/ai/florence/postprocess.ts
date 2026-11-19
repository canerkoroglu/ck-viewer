/**
 * Florence-2 answer post-processing ("pure_text" tasks). Captions: special tokens are already skipped by the
 * decoder; whitespace is collapsed, the first letter capitalised, and an answer cut at the token limit loses its
 * unfinished last sentence. OCR: Florence emits the recognised lines run together with `</s>`/`<pad>` artefacts and,
 * on photos without legible text, short junk ("", "-", "1 2") — line breaks are kept, lines are trimmed and
 * de-duplicated, and an answer with fewer than MIN_OCR_CHARS letters or digits counts as "no text".
 */

const SPECIAL = /<\/?s>|<pad>|<unk>|<loc_\d+>|<(?:poly|sep|od|ocr)>|<\/(?:od|ocr)>/g
const MIN_OCR_CHARS = 3

export function cleanCaption(raw: string, complete = true): string {
  let s = raw.replace(SPECIAL, ' ').replace(/\s+/g, ' ').trim()
  if (!complete) {
    const end = Math.max(s.lastIndexOf('. '), s.lastIndexOf('! '), s.lastIndexOf('? '), /[.!?]$/.test(s) ? s.length - 1 : -1)
    if (end > 0) s = s.slice(0, end + 1)
  }
  return s ? s[0].toUpperCase() + s.slice(1) : ''
}

export function cleanOcr(raw: string): string {
  const seen = new Set<string>()
  const lines: string[] = []
  for (const part of raw.normalize('NFC').replace(SPECIAL, '\n').split(/\r?\n/)) {
    const line = part.replace(/[ \t\u00a0]+/g, ' ').trim()
    if (!line || seen.has(line.toLowerCase())) continue
    seen.add(line.toLowerCase())
    lines.push(line)
  }
  const text = lines.join('\n')
  const alnum = text.match(/[\p{L}\p{N}]/gu)?.length ?? 0
  return alnum >= MIN_OCR_CHARS ? text : ''
}
