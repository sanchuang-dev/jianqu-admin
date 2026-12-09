import { constants as fsConstants } from 'node:fs'
import { copyFile, link, mkdir, mkdtemp, open, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { FileHandle } from 'node:fs/promises'
import type { Config } from '../config.js'
import { MAX_APK_BYTES } from './apk.js'

const MULTIPART_OVERHEAD_BYTES = 64 * 1024
const MAX_PART_HEADERS_BYTES = 8 * 1024
const boundaryPattern = /^[0-9A-Za-z'()+_,\-./:=? ]{1,70}$/

export class UploadError extends Error {
  constructor(readonly code: 'invalid' | 'too_large', reason: string) {
    super(reason)
    this.name = 'UploadError'
  }
}

export function appOpsEnvironment(config: Config) {
  return config.deviceBinding?.environment ?? 'DEV'
}

export function appOpsAssetPath(config: Config, appId: string, versionId: string) {
  return join(config.appOpsStorageDir, appOpsEnvironment(config), appId, versionId + '.apk')
}

export function multipartBoundary(contentType: string | null) {
  if (!contentType) return null
  const [type, ...parameters] = contentType.split(';')
  if (type?.trim().toLowerCase() !== 'multipart/form-data') return null
  for (const parameter of parameters) {
    const separator = parameter.indexOf('=')
    if (separator < 0) continue
    if (parameter.slice(0, separator).trim().toLowerCase() !== 'boundary') continue
    let value = parameter.slice(separator + 1).trim()
    if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) value = value.slice(1, -1)
    return boundaryPattern.test(value) && !value.endsWith(' ') ? value : null
  }
  return null
}

function declaredLength(request: Request) {
  const value = request.headers.get('content-length')
  if (value === null) return null
  if (!/^\d{1,12}$/.test(value)) return Number.NaN
  return Number(value)
}

function multipartError(code: 'invalid' | 'too_large', reason: string): never {
  throw new UploadError(code, reason)
}

async function writeAll(handle: FileHandle, data: Buffer) {
  let written = 0
  while (written < data.length) {
    const result = await handle.write(data, written, data.length - written)
    if (result.bytesWritten === 0) throw new UploadError('invalid', 'upload write stalled')
    written += result.bytesWritten
  }
}

type UploadedFile = {
  tempPath: string
  sizeBytes: number
  cleanup: () => Promise<void>
}

type UploadState = 'start' | 'headers' | 'data' | 'end'

/** Streams exactly one multipart file field named "file" into an isolated
 * temporary directory. It never trusts the client filename or extra fields. */
export async function receiveApkUpload(request: Request, config: Config): Promise<UploadedFile> {
  const boundary = multipartBoundary(request.headers.get('content-type'))
  if (!boundary) throw new UploadError('invalid', 'multipart boundary is missing')
  const declared = declaredLength(request)
  if (declared !== null && (!Number.isFinite(declared) || declared > MAX_APK_BYTES + MULTIPART_OVERHEAD_BYTES)) {
    throw new UploadError('too_large', 'declared upload size exceeds the limit')
  }
  if (!request.body) throw new UploadError('invalid', 'request body is missing')
  const tempRoot = join(config.appOpsStorageDir, '.tmp')
  await mkdir(tempRoot, { recursive: true })
  const tempDirectory = await mkdtemp(join(tempRoot, 'upload-'))
  const tempPath = join(tempDirectory, 'upload.apk')
  const cleanup = async () => { await rm(tempDirectory, { recursive: true, force: true }) }
  const handle = await open(tempPath, 'wx', 0o600)
  const reader = request.body.getReader()
  const delimiter = Buffer.from('\r\n--' + boundary, 'latin1')
  const opening = Buffer.from('--' + boundary, 'latin1')
  let buffer = Buffer.alloc(0)
  let state: UploadState = 'start'
  let fileSeen = false
  let fileBytes = 0
  let receivedBytes = 0

  const writeFile = async (data: Buffer) => {
    if (data.length === 0) return
    fileBytes += data.length
    if (fileBytes > MAX_APK_BYTES) multipartError('too_large', 'APK exceeds the size limit')
    await writeAll(handle, data)
  }

  const parseHeaders = (raw: string) => {
    if (fileSeen) multipartError('invalid', 'only one file field is accepted')
    let disposition: string | null = null
    for (const line of raw.split('\r\n')) {
      const separator = line.indexOf(':')
      if (separator <= 0) multipartError('invalid', 'invalid multipart header')
      const name = line.slice(0, separator).trim().toLowerCase()
      const value = line.slice(separator + 1).trim()
      if (name === 'content-disposition') disposition = value
      else if (name === 'content-type') continue
      else if (name === 'content-transfer-encoding') multipartError('invalid', 'transfer encoding is unsupported')
      else multipartError('invalid', 'unexpected multipart header')
    }
    if (!disposition || !/^form-data\s*;/i.test(disposition)) multipartError('invalid', 'file field is missing')
    const parameters = disposition.slice(disposition.indexOf(';') + 1).split(';')
    let field: string | null = null
    let filename: string | null = null
    for (const parameter of parameters) {
      const separator = parameter.indexOf('=')
      if (separator < 0) continue
      const name = parameter.slice(0, separator).trim().toLowerCase()
      let value = parameter.slice(separator + 1).trim()
      if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) value = value.slice(1, -1)
      if (name === 'name') field = value
      else if (name === 'filename' || name === 'filename*') filename = value
    }
    if (field !== 'file' || filename === null) multipartError('invalid', 'only a file field named file is accepted')
    fileSeen = true
    state = 'data'
  }

  const processBuffer = async () => {
    for (;;) {
      if (state === 'start') {
        if (buffer.length < opening.length + 2) return
        if (!buffer.subarray(0, opening.length).equals(opening)) multipartError('invalid', 'multipart preamble is invalid')
        const suffix = buffer.subarray(opening.length, opening.length + 2)
        buffer = buffer.subarray(opening.length + 2)
        if (suffix.equals(Buffer.from('--'))) { state = 'end'; continue }
        if (!suffix.equals(Buffer.from('\r\n'))) multipartError('invalid', 'multipart opening delimiter is invalid')
        state = 'headers'
      } else if (state === 'headers') {
        const index = buffer.indexOf('\r\n\r\n')
        if (index < 0) {
          if (buffer.length > MAX_PART_HEADERS_BYTES) multipartError('invalid', 'multipart headers are too large')
          return
        }
        if (index > MAX_PART_HEADERS_BYTES) multipartError('invalid', 'multipart headers are too large')
        const headers = buffer.toString('latin1', 0, index)
        buffer = buffer.subarray(index + 4)
        parseHeaders(headers)
      } else if (state === 'data') {
        const index = buffer.indexOf(delimiter)
        if (index < 0) {
          const keep = Math.min(buffer.length, delimiter.length + 4)
          const flush = buffer.length - keep
          if (flush > 0) {
            await writeFile(buffer.subarray(0, flush))
            buffer = buffer.subarray(flush)
          }
          return
        }
        if (index > 0) {
          await writeFile(buffer.subarray(0, index))
          buffer = buffer.subarray(index)
        }
        if (buffer.length < delimiter.length + 2) return
        const suffix = buffer.subarray(delimiter.length, delimiter.length + 2)
        if (!suffix.equals(Buffer.from('--')) && !suffix.equals(Buffer.from('\r\n'))) multipartError('invalid', 'multipart closing delimiter is invalid')
        buffer = buffer.subarray(delimiter.length + 2)
        if (suffix.equals(Buffer.from('--'))) state = 'end'
        else state = 'headers'
      } else {
        buffer = Buffer.alloc(0)
        return
      }
    }
  }

  try {
    for (;;) {
      const chunk = await reader.read()
      if (chunk.done) break
      receivedBytes += chunk.value.length
      if (receivedBytes > MAX_APK_BYTES + MULTIPART_OVERHEAD_BYTES) multipartError('too_large', 'upload exceeds the size limit')
      buffer = buffer.length === 0 ? Buffer.from(chunk.value) : Buffer.concat([buffer, Buffer.from(chunk.value)])
      await processBuffer()
    }
    await processBuffer()
    if ((state as UploadState) !== 'end' || !fileSeen) multipartError('invalid', 'multipart upload is incomplete')
    await handle.sync()
    await handle.close()
    if (fileBytes === 0) throw new UploadError('invalid', 'uploaded file is empty')
    return { tempPath, sizeBytes: fileBytes, cleanup }
  } catch (error) {
    try { await reader.cancel() } catch { /* The request may already be aborted. */ }
    await handle.close().catch(() => undefined)
    await cleanup().catch(() => undefined)
    throw error
  }
}

export async function publishApk(tempPath: string, targetPath: string) {
  await mkdir(dirname(targetPath), { recursive: true })
  try {
    await link(tempPath, targetPath)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw error
    await copyFile(tempPath, targetPath, fsConstants.COPYFILE_EXCL)
  }
  await rm(tempPath, { force: true }).catch(() => undefined)
}

export async function removeApk(path: string) {
  await rm(path, { force: true })
}
