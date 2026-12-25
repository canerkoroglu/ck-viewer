import { RpcError } from '@shared/rpc'
import { t } from '@shared/i18n'

/** Another address for a model's files, entered by the user when the usual source cannot be reached. */

interface SourceFile {
  name: string
  url: string
}

const lastSegment = (path: string): string => decodeURIComponent(path.slice(path.lastIndexOf('/') + 1))
const extension = (name: string): string => /\.[a-z0-9]+$/i.exec(name)?.[0].toLowerCase() ?? ''

/** Path of a catalog file inside its repository (`…/resolve/<revision>/onnx/x.onnx` → `onnx/x.onnx`). */
const repoPath = (f: SourceFile): string => /\/(?:resolve|raw)\/[^/]+\/(.+)$/.exec(f.url)?.[1] ?? f.name

/**
 * Addresses to try for each file, by file name. A model with one file takes the address of that file; every model
 * takes the address of a folder, laid out like the original repository or flat. Links to a Hugging Face or GitHub
 * page are turned into download links. The files are checked by SHA-256 whatever the address.
 */
export function sourceUrls(files: readonly SourceFile[], address: string): Map<string, string[]> {
  const bad = (key: 'badAddress' | 'folderAddress') => new RpcError('VALIDATION', t(`core.models.${key}`, { files: files.map((f) => f.name).join(', ') }))
  let u: URL
  try {
    u = new URL(address.trim())
    decodeURIComponent(u.pathname)
  } catch {
    throw bad('badAddress')
  }
  if (u.protocol !== 'https:' || u.username || u.password) throw bad('badAddress')
  u.hash = ''
  u.pathname = u.pathname.replace(/^(\/[^/]+\/[^/]+)\/(?:blob|tree)\//, u.hostname === 'github.com' ? '$1/raw/' : '$1/resolve/')
  const last = lastSegment(u.pathname)
  const isFile = files.some((f) => f.name === last || (extension(last) !== '' && extension(last) === extension(f.name)))
  if (isFile) {
    if (files.length > 1) throw bad('folderAddress')
    return new Map([[files[0].name, [u.toString()]]])
  }
  const base = u.pathname.replace(/\/+$/, '')
  const at = (path: string): string => {
    const x = new URL(u)
    x.pathname = `${base}/${path}`
    return x.toString()
  }
  return new Map(files.map((f) => [f.name, [...new Set([at(repoPath(f)), at(f.name)])]]))
}
