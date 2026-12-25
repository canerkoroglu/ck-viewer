#!/usr/bin/env node
/**
 * Downloads the bundled face models (OpenCV Zoo, YuNet MIT / SFace Apache-2.0) into resources/models and verifies
 * their SHA-256 (pins match src/core/models.ts). Existing files with the right hash are kept.
 *   pnpm fetch:models
 */
import { createHash } from 'node:crypto'
import { createReadStream, existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const dir = join(root, 'resources', 'models')
const ZOO = 'https://github.com/opencv/opencv_zoo/raw/26cc381e4d2594bb9f47a26eb8fd96c94a13660d/models'

const MODELS = [
  {
    name: 'face_detection_yunet_2026may.onnx',
    url: `${ZOO}/face_detection_yunet/face_detection_yunet_2026may.onnx`,
    sha256: 'ebafce4e3c118d6554634be5c27ab333b4c047a9a8c3faf1d7cf93101c22f0f0',
    bytes: 229738
  },
  {
    name: 'face_recognition_sface_2021dec.onnx',
    url: `${ZOO}/face_recognition_sface/face_recognition_sface_2021dec.onnx`,
    sha256: '0ba9fbfa01b5270c96627c4ef784da859931e02f04419c829e83484087c34e79',
    bytes: 38696353
  }
]

function sha256File(path) {
  return new Promise((resolve, reject) => {
    const h = createHash('sha256')
    createReadStream(path)
      .on('data', (c) => h.update(c))
      .on('error', reject)
      .on('end', () => resolve(h.digest('hex')))
  })
}

async function fetchModel(m) {
  const dest = join(dir, m.name)
  if (existsSync(dest) && (await sha256File(dest)) === m.sha256) {
    console.log(`ok       ${m.name}`)
    return
  }
  console.log(`download ${m.name}`)
  const res = await fetch(m.url, { redirect: 'follow' })
  if (!res.ok) throw new Error(`${m.name}: HTTP ${res.status}`)
  const buf = Buffer.from(await res.arrayBuffer())
  const hash = createHash('sha256').update(buf).digest('hex')
  if (hash !== m.sha256) throw new Error(`${m.name}: SHA-256 mismatch (got ${hash}, expected ${m.sha256})`)
  if (buf.length !== m.bytes) throw new Error(`${m.name}: size mismatch (got ${buf.length}, expected ${m.bytes})`)
  const tmp = `${dest}.part`
  writeFileSync(tmp, buf)
  renameSync(tmp, dest)
  console.log(`verified ${m.name}`)
}

mkdirSync(dir, { recursive: true })
let failed = false
for (const m of MODELS) {
  try {
    await fetchModel(m)
  } catch (err) {
    failed = true
    rmSync(join(dir, `${m.name}.part`), { force: true })
    console.error(String(err instanceof Error ? err.message : err))
  }
}
process.exit(failed ? 1 : 0)
