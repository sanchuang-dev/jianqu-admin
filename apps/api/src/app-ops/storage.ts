import { constants as fsConstants, createWriteStream } from 'node:fs'
import { copyFile, link, mkdir, mkdtemp, open, rm, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import Busboy from 'busboy'
import type { Config } from '../config.js'
import { MAX_APK_BYTES } from './apk.js'

const MAX_REQUEST_BYTES = MAX_APK_BYTES + 64 * 1024
const UPLOAD_TIMEOUT_MS = 5 * 60 * 1000

export class UploadError extends Error {
  constructor(readonly code: 'invalid' | 'too_large', reason: string) { super(reason); this.name = 'UploadError' }
}
export function appOpsEnvironment(config: Config) {
  return config.deviceBinding?.environment ?? 'DEV'
}
export function appOpsAssetPath(config: Config, appId: string, versionId: string) {
  return join(config.appOpsStorageDir, appOpsEnvironment(config), appId, versionId + '.apk')
}

export async function receiveApkUpload(request: Request, config: Config) {
  const type = request.headers.get('content-type')
  if (!type || !/^multipart\/form-data\s*;/i.test(type) || !request.body) throw new UploadError('invalid', 'multipart file is required')
  const length = request.headers.get('content-length')
  if (length !== null && (!/^\d+$/.test(length) || Number(length) > MAX_REQUEST_BYTES)) throw new UploadError('too_large', 'upload too large')
  let parser
  try {
    // A second part is always rejected; MAX+1 allows an exact-size file.
    parser = Busboy({ headers: { 'content-type': type }, limits: { files: 1, fields: 0, parts: 2, fileSize: MAX_APK_BYTES + 1, headerPairs: 32 } })
  } catch { throw new UploadError('invalid', 'invalid multipart headers') }
  const root = join(config.appOpsStorageDir, '.tmp')
  await mkdir(root, { recursive: true })
  const dir = await mkdtemp(join(root, 'upload-'))
  const tempPath = join(dir, 'upload.apk')
  const cleanup = () => rm(dir, { recursive: true, force: true })
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(UPLOAD_TIMEOUT_MS)])
  let received = 0
  let invalid = false
  let tooLarge = false
  let writing: Promise<void> | undefined
  let writeError: unknown
  const limit = new Transform({ transform(chunk: Buffer, _encoding, callback) {
    received += chunk.length
    callback(received > MAX_REQUEST_BYTES ? new UploadError('too_large', 'upload too large') : null, chunk)
  } })
  parser.on('filesLimit', () => { invalid = true })
  parser.on('fieldsLimit', () => { invalid = true })
  parser.on('partsLimit', () => { invalid = true })
  parser.on('file', (name, file, info) => {
    if (name !== 'file' || !info.filename || writing || !['7bit', '8bit', 'binary'].includes(info.encoding)) {
      invalid = true; file.resume(); return
    }
    file.on('limit', () => { tooLarge = true })
    writing = pipeline(file, createWriteStream(tempPath, { flags: 'wx', mode: 0o600 }), { signal })
      .catch(error => { writeError = error; parser.destroy(error instanceof Error ? error : new Error('upload write failed')) })
  })
  try {
    await pipeline(Readable.fromWeb(request.body as import('node:stream/web').ReadableStream), limit, parser, { signal })
    await writing
    if (writeError) throw writeError
    if (tooLarge) throw new UploadError('too_large', 'APK too large')
    if (invalid || !writing) throw new UploadError('invalid', 'exactly one file is required')
    const info = await stat(tempPath)
    if (!info.size) throw new UploadError('invalid', 'empty APK')
    if (info.size > MAX_APK_BYTES) throw new UploadError('too_large', 'APK too large')
    const handle = await open(tempPath, 'r+')
    try { await handle.sync() } finally { await handle.close() }
    return { tempPath, sizeBytes: info.size, cleanup }
  } catch (error) {
    await writing
    await cleanup()
    if (error instanceof UploadError) throw error
    if (writeError && !signal.aborted) throw writeError
    throw new UploadError('invalid', 'upload interrupted or malformed')
  }
}

export async function publishApk(tempPath: string, targetPath: string) {
  await mkdir(dirname(targetPath), { recursive: true })
  try { await link(tempPath, targetPath) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw error
    await copyFile(tempPath, targetPath, fsConstants.COPYFILE_EXCL)
  }
  await rm(tempPath, { force: true })
}
export async function removeApk(path: string) { await rm(path, { force: true }) }
