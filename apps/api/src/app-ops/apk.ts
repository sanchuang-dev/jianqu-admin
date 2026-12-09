import { createHash, createPublicKey, constants, verify as verifySignature, X509Certificate, type KeyObject } from 'node:crypto'
import { open, type FileHandle } from 'node:fs/promises'
import { inflateRawSync } from 'node:zlib'

export const MAX_APK_BYTES = 268435456
export const MAX_VERSION_CODE = 2100000000
const MAX_MANIFEST_BYTES = 8 * 1024 * 1024
const MAX_SIGNING_BLOCK_BYTES = 16 * 1024 * 1024
const CHUNK_BYTES = 1024 * 1024

export class ApkValidationError extends Error {
  constructor(readonly reason: string) {
    super(reason)
    this.name = 'ApkValidationError'
  }
}

export type ApkMetadata = {
  packageName: string
  versionCode: number
  versionName: string
  minSdk: number
  sizeBytes: number
  sha256: string
  signerSha256: string
  abis: string[]
}

type ZipEntry = {
  name: string
  flags: number
  method: number
  compressedSize: number
  uncompressedSize: number
  localOffset: number
}

type ZipLayout = {
  entries: ZipEntry[]
  centralDirectoryOffset: number
  eocdOffset: number
}

type SigningBlock = {
  offset: number
  v2: Buffer | null
  v3: Buffer | null
}

const SIGNATURE_ALGORITHMS = new Map<number, { hash: 'sha256' | 'sha512'; kind: 'rsa-pss' | 'rsa-pkcs1' | 'ecdsa' | 'dsa' }>([
  [0x0101, { hash: 'sha256', kind: 'rsa-pss' }],
  [0x0102, { hash: 'sha512', kind: 'rsa-pss' }],
  [0x0103, { hash: 'sha256', kind: 'rsa-pkcs1' }],
  [0x0104, { hash: 'sha512', kind: 'rsa-pkcs1' }],
  [0x0201, { hash: 'sha256', kind: 'ecdsa' }],
  [0x0202, { hash: 'sha512', kind: 'ecdsa' }],
  [0x0301, { hash: 'sha256', kind: 'dsa' }],
])

const SIG_BLOCK_V2 = 0x7109871a
const SIG_BLOCK_V3 = 0xf05368c0

function invalid(reason: string): never {
  throw new ApkValidationError(reason)
}

function uint32(value: number) {
  const buffer = Buffer.allocUnsafe(4)
  buffer.writeUInt32LE(value, 0)
  return buffer
}

function lengthPrefixed(data: Buffer, offset: number): { value: Buffer; next: number } {
  if (offset < 0 || offset + 4 > data.length) return invalid('truncated length-prefixed field')
  const length = data.readUInt32LE(offset)
  const start = offset + 4
  if (length > data.length - start) return invalid('length-prefixed field out of bounds')
  return { value: data.subarray(start, start + length), next: start + length }
}

function sequence(data: Buffer): Buffer[] {
  const result: Buffer[] = []
  let offset = 0
  while (offset < data.length) {
    const item = lengthPrefixed(data, offset)
    result.push(item.value)
    offset = item.next
    if (result.length > 32) return invalid('signature sequence too large')
  }
  if (offset !== data.length) return invalid('trailing sequence bytes')
  return result
}

async function readExact(handle: FileHandle, offset: number, length: number): Promise<Buffer> {
  if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 || length < 0) return invalid('invalid file range')
  const buffer = Buffer.alloc(length)
  let read = 0
  while (read < length) {
    const result = await handle.read(buffer, read, length - read, offset + read)
    if (result.bytesRead === 0) return invalid('unexpected end of file')
    read += result.bytesRead
  }
  return buffer
}

async function hashFile(handle: FileHandle, size: number) {
  const hash = createHash('sha256')
  const buffer = Buffer.allocUnsafe(CHUNK_BYTES)
  let offset = 0
  while (offset < size) {
    const length = Math.min(buffer.length, size - offset)
    const result = await handle.read(buffer, 0, length, offset)
    if (result.bytesRead === 0) return invalid('unexpected end of file')
    hash.update(buffer.subarray(0, result.bytesRead))
    offset += result.bytesRead
  }
  return hash.digest('hex')
}

async function readZipLayout(handle: FileHandle, size: number): Promise<ZipLayout> {
  const tailLength = Math.min(size, 22 + 0xffff)
  const tail = await readExact(handle, size - tailLength, tailLength)
  let eocdIndex = -1
  for (let index = tail.length - 22; index >= 0; index--) {
    if (tail.readUInt32LE(index) === 0x06054b50 && tail.readUInt16LE(index + 20) === tail.length - index - 22) {
      eocdIndex = index
      break
    }
  }
  if (eocdIndex < 0) return invalid('missing zip end of central directory')
  if (tail.readUInt16LE(eocdIndex + 4) !== 0 || tail.readUInt16LE(eocdIndex + 6) !== 0) return invalid('multi-disk zip is unsupported')
  const entryCount = tail.readUInt16LE(eocdIndex + 10)
  const centralDirectorySize = tail.readUInt32LE(eocdIndex + 12)
  const centralDirectoryOffset = tail.readUInt32LE(eocdIndex + 16)
  if (entryCount === 0xffff || centralDirectorySize === 0xffffffff || centralDirectoryOffset === 0xffffffff) return invalid('zip64 is unsupported')
  if (entryCount > 200000) return invalid('too many zip entries')
  const eocdOffset = size - tailLength + eocdIndex
  if (centralDirectoryOffset + centralDirectorySize !== eocdOffset) return invalid('central directory bounds are invalid')
  const centralDirectory = await readExact(handle, centralDirectoryOffset, centralDirectorySize)
  const entries: ZipEntry[] = []
  let offset = 0
  for (let index = 0; index < entryCount; index++) {
    if (offset + 46 > centralDirectory.length) return invalid('truncated central directory')
    if (centralDirectory.readUInt32LE(offset) !== 0x02014b50) return invalid('invalid central directory entry')
    const flags = centralDirectory.readUInt16LE(offset + 8)
    const method = centralDirectory.readUInt16LE(offset + 10)
    const compressedSize = centralDirectory.readUInt32LE(offset + 20)
    const uncompressedSize = centralDirectory.readUInt32LE(offset + 24)
    const nameLength = centralDirectory.readUInt16LE(offset + 28)
    const extraLength = centralDirectory.readUInt16LE(offset + 30)
    const commentLength = centralDirectory.readUInt16LE(offset + 32)
    const localOffset = centralDirectory.readUInt32LE(offset + 42)
    if (flags & 0x1) return invalid('encrypted zip entries are unsupported')
    if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff || localOffset === 0xffffffff) return invalid('zip64 is unsupported')
    if (offset + 46 + nameLength + extraLength + commentLength > centralDirectory.length) return invalid('truncated central directory entry')
    const name = centralDirectory.toString(flags & 0x800 ? 'utf8' : 'latin1', offset + 46, offset + 46 + nameLength)
    if (name.length === 0 || name.includes('\u0000')) return invalid('invalid zip entry name')
    entries.push({ name, flags, method, compressedSize, uncompressedSize, localOffset })
    offset += 46 + nameLength + extraLength + commentLength
  }
  if (offset !== centralDirectory.length) return invalid('trailing central directory bytes')
  return { entries, centralDirectoryOffset, eocdOffset }
}

async function readZipEntry(handle: FileHandle, fileSize: number, entry: ZipEntry): Promise<Buffer> {
  if (entry.uncompressedSize > MAX_MANIFEST_BYTES) return invalid('entry is too large')
  const local = await readExact(handle, entry.localOffset, 30)
  if (local.readUInt32LE(0) !== 0x04034b50) return invalid('invalid local zip header')
  const nameLength = local.readUInt16LE(26)
  const extraLength = local.readUInt16LE(28)
  const dataOffset = entry.localOffset + 30 + nameLength + extraLength
  if (dataOffset + entry.compressedSize > fileSize) return invalid('entry data out of bounds')
  const compressed = await readExact(handle, dataOffset, entry.compressedSize)
  let data: Buffer
  if (entry.method === 0) {
    if (entry.compressedSize !== entry.uncompressedSize) return invalid('stored entry size mismatch')
    data = compressed
  } else if (entry.method === 8) {
    try {
      data = inflateRawSync(compressed, { maxOutputLength: MAX_MANIFEST_BYTES })
    } catch {
      return invalid('invalid deflate entry')
    }
  } else {
    return invalid('unsupported zip compression method')
  }
  if (data.length !== entry.uncompressedSize) return invalid('entry size mismatch')
  return data
}

type Attribute = {
  resourceId: number
  name: string
  rawValue: number
  dataType: number
  data: number
}

function parseStringPool(chunk: Buffer): string[] {
  if (chunk.length < 28) return invalid('truncated string pool')
  const headerSize = chunk.readUInt16LE(2)
  const stringCount = chunk.readUInt32LE(8)
  const flags = chunk.readUInt32LE(16)
  const stringsStart = chunk.readUInt32LE(20)
  if (headerSize < 28 || headerSize + stringCount * 4 > chunk.length || stringsStart > chunk.length) return invalid('invalid string pool header')
  const utf8 = (flags & 0x100) !== 0
  const strings: string[] = []
  for (let index = 0; index < stringCount; index++) {
    let offset = stringsStart + chunk.readUInt32LE(headerSize + index * 4)
    if (offset >= chunk.length) return invalid('string offset out of bounds')
    let length: number
    if (utf8) {
      length = chunk[offset++]!
      if (length & 0x80) length = ((length & 0x7f) << 8) | chunk[offset++]!
      let byteLength = chunk[offset++]!
      if (byteLength & 0x80) byteLength = ((byteLength & 0x7f) << 8) | chunk[offset++]!
      if (offset + byteLength > chunk.length) return invalid('string out of bounds')
      strings.push(chunk.toString('utf8', offset, offset + byteLength))
    } else {
      length = chunk.readUInt16LE(offset)
      offset += 2
      if (length & 0x8000) {
        length = ((length & 0x7fff) << 16) | chunk.readUInt16LE(offset)
        offset += 2
      }
      const byteLength = length * 2
      if (offset + byteLength > chunk.length) return invalid('string out of bounds')
      strings.push(chunk.toString('utf16le', offset, offset + byteLength))
    }
  }
  return strings
}

function parseBinaryManifest(data: Buffer) {
  if (data.length < 8 || data.readUInt16LE(0) !== 0x0003) return invalid('invalid binary manifest')
  const totalSize = data.readUInt32LE(4)
  if (totalSize !== data.length) return invalid('invalid binary manifest size')
  let strings: string[] | null = null
  let resourceIds: number[] = []
  let packageName: string | null = null
  let split: string | null = null
  let versionCode: number | null = null
  let versionName: string | null = null
  let minSdk: number | null = null
  let sawMinSdk = false
  let testOnly = false
  let sawManifest = false

  const stringAt = (index: number) => index === 0xffffffff ? null : strings?.[index] ?? null
  const valueOf = (attribute: Attribute): string | null => {
    if (attribute.rawValue !== 0xffffffff) return stringAt(attribute.rawValue)
    if (attribute.dataType === 0x03) return stringAt(attribute.data)
    return null
  }
  const numberValue = (attribute: Attribute): number | null => {
    if (attribute.dataType === 0x10 || attribute.dataType === 0x11) return attribute.data
    const value = valueOf(attribute)
    if (value === null || !/^\d+$/.test(value)) return null
    const parsed = Number(value)
    return Number.isSafeInteger(parsed) ? parsed : null
  }
  const booleanValue = (attribute: Attribute): boolean | null => {
    if (attribute.dataType === 0x12) return attribute.data !== 0
    const value = valueOf(attribute)
    return value === 'true' ? true : value === 'false' ? false : null
  }

  let offset = data.readUInt16LE(2)
  while (offset + 8 <= data.length) {
    const type = data.readUInt16LE(offset)
    const headerSize = data.readUInt16LE(offset + 2)
    const chunkSize = data.readUInt32LE(offset + 4)
    if (chunkSize < 8 || offset + chunkSize > data.length) return invalid('invalid binary manifest chunk')
    const chunk = data.subarray(offset, offset + chunkSize)
    if (type === 0x0001 && strings === null) {
      strings = parseStringPool(chunk)
    } else if (type === 0x0180 && headerSize <= chunkSize) {
      const count = (chunkSize - headerSize) >>> 2
      resourceIds = Array.from({ length: count }, (_, index) => chunk.readUInt32LE(headerSize + index * 4))
    } else if (type === 0x0102) {
      if (chunk.length < 36 || strings === null) return invalid('truncated binary manifest element')
      const nameIndex = chunk.readUInt32LE(20)
      const elementName = stringAt(nameIndex)
      if (elementName === null) return invalid('missing element name')
      const attributeStart = chunk.readUInt16LE(24)
      const attributeSize = chunk.readUInt16LE(26)
      const attributeCount = chunk.readUInt16LE(28)
      if (attributeSize < 20 || 16 + attributeStart + attributeCount * attributeSize > chunk.length) return invalid('invalid binary manifest attributes')
      const attributes: Attribute[] = []
      for (let index = 0; index < attributeCount; index++) {
        const base = 16 + attributeStart + index * attributeSize
        const name = stringAt(chunk.readUInt32LE(base + 4)) ?? ''
        attributes.push({
          resourceId: resourceIds[chunk.readUInt32LE(base + 4)] ?? 0,
          name,
          rawValue: chunk.readUInt32LE(base + 8),
          dataType: chunk[base + 15]!,
          data: chunk.readUInt32LE(base + 16),
        })
      }
      const attribute = (id: number, name: string) => attributes.find(item => item.resourceId === id) ?? attributes.find(item => item.name === name)
      if (!sawManifest && elementName === 'manifest') {
        sawManifest = true
        const packageAttribute = attributes.find(item => item.name === 'package')
        if (packageAttribute) packageName = valueOf(packageAttribute)
        const splitAttribute = attributes.find(item => item.name === 'split')
        if (splitAttribute) split = valueOf(splitAttribute)
        const code = attribute(0x0101021b, 'versionCode')
        if (code) versionCode = numberValue(code)
        const name = attribute(0x0101021c, 'versionName')
        if (name) versionName = valueOf(name)
      } else if (elementName === 'uses-sdk') {
        const sdk = attribute(0x0101020c, 'minSdkVersion')
        if (sdk) {
          sawMinSdk = true
          minSdk = numberValue(sdk)
        }
      } else if (elementName === 'application') {
        const flag = attribute(0x01010272, 'testOnly')
        if (flag) testOnly = booleanValue(flag) === true
      }
    }
    offset += chunkSize
  }
  if (!sawManifest) return invalid('manifest element is missing')
  if (!packageName || !/^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)+$/.test(packageName) || packageName.length > 255) return invalid('invalid package name')
  if (split) return invalid('split APK is unsupported')
  if (testOnly) return invalid('testOnly APK is unsupported')
  if (versionCode === null || !Number.isInteger(versionCode) || versionCode < 1 || versionCode > MAX_VERSION_CODE) return invalid('invalid versionCode')
  if (!versionName || versionName.length > 160) return invalid('invalid versionName')
  if (sawMinSdk && (minSdk === null || !Number.isInteger(minSdk) || minSdk < 1)) return invalid('invalid minSdkVersion')
  return { packageName, versionCode, versionName, minSdk: minSdk ?? 1 }
}

async function readSigningBlock(handle: FileHandle, size: number, centralDirectoryOffset: number): Promise<SigningBlock | null> {
  if (centralDirectoryOffset < 32) return null
  const footer = await readExact(handle, centralDirectoryOffset - 24, 24)
  if (footer.toString('ascii', 8, 24) !== 'APK Sig Block 42') return null
  const blockSize = footer.readBigUInt64LE(0)
  if (blockSize < 24n || blockSize > BigInt(MAX_SIGNING_BLOCK_BYTES) || blockSize + 8n > BigInt(centralDirectoryOffset)) return invalid('invalid APK signing block size')
  const total = Number(blockSize + 8n)
  const offset = centralDirectoryOffset - total
  const block = await readExact(handle, offset, total)
  if (block.readBigUInt64LE(0) !== blockSize) return invalid('APK signing block size mismatch')
  let v2: Buffer | null = null
  let v3: Buffer | null = null
  let cursor = 8
  const end = block.length - 24
  while (cursor < end) {
    if (cursor + 8 > end) return invalid('truncated APK signing block pair')
    const pairSize = block.readBigUInt64LE(cursor)
    cursor += 8
    if (pairSize < 4n || pairSize > BigInt(end - cursor)) return invalid('invalid APK signing block pair')
    const pairEnd = cursor + Number(pairSize)
    const id = block.readUInt32LE(cursor)
    const value = block.subarray(cursor + 4, pairEnd)
    if (id === SIG_BLOCK_V2) v2 = value
    else if (id === SIG_BLOCK_V3) v3 = value
    cursor = pairEnd
  }
  if (cursor !== end) return invalid('trailing APK signing block bytes')
  return v2 || v3 ? { offset, v2, v3 } : null
}

function signerCertificate(scheme: 'v2' | 'v3', value: Buffer) {
  const outer = lengthPrefixed(value, 0)
  if (outer.next !== value.length) return invalid('trailing signer sequence bytes')
  const signers = sequence(outer.value)
  if (signers.length !== 1) return invalid('exactly one APK signer is required')
  const signer = signers[0]!
  const signedData = lengthPrefixed(signer, 0)
  let cursor = signedData.next
  if (scheme === 'v3') {
    if (cursor + 8 > signer.length) return invalid('truncated v3 signer SDK range')
    cursor += 8
  }
  const signatures = lengthPrefixed(signer, cursor)
  const publicKey = lengthPrefixed(signer, signatures.next)
  if (publicKey.next !== signer.length) return invalid('trailing v3 signer bytes')

  const digestsField = lengthPrefixed(signedData.value, 0)
  const certificatesField = lengthPrefixed(signedData.value, digestsField.next)
  let signedCursor = certificatesField.next
  if (scheme === 'v3') {
    if (signedCursor + 8 > signedData.value.length) return invalid('truncated v3 signed SDK range')
    signedCursor += 8
  }
  const attributes = lengthPrefixed(signedData.value, signedCursor)
  if (attributes.next > signedData.value.length) return invalid('invalid signed data attributes')

  const digests = sequence(digestsField.value).map(entry => {
    if (entry.length < 4) return invalid('invalid content digest entry')
    const digest = lengthPrefixed(entry, 4)
    if (digest.next !== entry.length) return invalid('trailing content digest bytes')
    return { algorithm: entry.readUInt32LE(0), digest: digest.value }
  })
  const certificates = sequence(certificatesField.value)
  if (certificates.length === 0) return invalid('signer certificate is missing')
  const signatureEntries = sequence(signatures.value).map(entry => {
    if (entry.length < 4) return invalid('invalid signature entry')
    const signature = lengthPrefixed(entry, 4)
    if (signature.next !== entry.length) return invalid('trailing signature bytes')
    return { algorithm: entry.readUInt32LE(0), signature: signature.value }
  })
  if (signatureEntries.length === 0) return invalid('signer signature is missing')

  const certificate = certificates[0]!
  let certificateKey: KeyObject
  try {
    certificateKey = new X509Certificate(certificate).publicKey
  } catch {
    return invalid('invalid signer certificate')
  }
  let signerKey: KeyObject
  try {
    signerKey = createPublicKey({ key: publicKey.value, format: 'der', type: 'spki' })
  } catch {
    return invalid('invalid signer public key')
  }
  if (!certificateKey.export({ type: 'spki', format: 'der' }).equals(signerKey.export({ type: 'spki', format: 'der' }))) {
    return invalid('signer public key does not match certificate')
  }
  return {
    signedData: signedData.value,
    certificateSha256: createHash('sha256').update(certificate).digest('hex'),
    digests,
    signatures: signatureEntries,
    key: signerKey,
  }
}

function verifySignatureBytes(algorithm: number, data: Buffer, signature: Buffer, key: KeyObject) {
  const definition = SIGNATURE_ALGORITHMS.get(algorithm)
  if (!definition) return invalid('unsupported APK signature algorithm')
  if (definition.kind === 'rsa-pss') {
    return verifySignature(definition.hash, data, { key, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: definition.hash === 'sha256' ? 32 : 64 }, signature)
  }
  if (definition.kind === 'rsa-pkcs1') return verifySignature(definition.hash, data, { key, padding: constants.RSA_PKCS1_PADDING }, signature)
  return verifySignature(definition.hash, data, key, signature)
}

async function chunkedApkDigest(handle: FileHandle, hash: 'sha256' | 'sha512', size: number, centralDirectoryOffset: number, eocdOffset: number, signingBlockOffset: number) {
  const sections: { offset: number; length: number }[] = [
    { offset: 0, length: signingBlockOffset },
    { offset: centralDirectoryOffset, length: eocdOffset - centralDirectoryOffset },
  ]
  const chunkCount = sections.reduce((total, section) => total + Math.ceil(section.length / CHUNK_BYTES), 0) + 1
  const overall = createHash(hash)
  overall.update(Buffer.from([0x5a]))
  overall.update(uint32(chunkCount))
  const feed = (data: Buffer) => {
    const chunkHash = createHash(hash)
    chunkHash.update(Buffer.from([0xa5]))
    chunkHash.update(uint32(data.length))
    chunkHash.update(data)
    overall.update(chunkHash.digest())
  }
  for (const section of sections) {
    let consumed = 0
    while (consumed < section.length) {
      const length = Math.min(CHUNK_BYTES, section.length - consumed)
      feed(await readExact(handle, section.offset + consumed, length))
      consumed += length
    }
  }
  const eocd = Buffer.from(await readExact(handle, eocdOffset, size - eocdOffset))
  eocd.writeUInt32LE(signingBlockOffset, 16)
  feed(eocd)
  return overall.digest()
}

async function verifyScheme(handle: FileHandle, scheme: 'v2' | 'v3', value: Buffer, size: number, layout: ZipLayout, signingBlockOffset: number) {
  const signer = signerCertificate(scheme, value)
  for (const entry of signer.signatures) {
    const definition = SIGNATURE_ALGORITHMS.get(entry.algorithm)
    if (!definition) return invalid('unsupported APK signature algorithm')
    if (!verifySignatureBytes(entry.algorithm, signer.signedData, entry.signature, signer.key)) return invalid('APK signature verification failed')
    const digest = signer.digests.find(item => item.algorithm === entry.algorithm)
    if (!digest) return invalid('content digest is missing for signature')
    const expectedLength = definition.hash === 'sha256' ? 32 : 64
    if (digest.digest.length !== expectedLength) return invalid('content digest length mismatch')
    const actual = await chunkedApkDigest(handle, definition.hash, size, layout.centralDirectoryOffset, layout.eocdOffset, signingBlockOffset)
    if (!actual.equals(digest.digest)) return invalid('APK content digest mismatch')
  }
  return signer.certificateSha256
}

function abisFromEntries(entries: ZipEntry[]) {
  const abis = new Set<string>()
  for (const entry of entries) {
    const match = /^lib\/([A-Za-z0-9_-]{1,32})\/[^/]+$/.exec(entry.name)
    if (match) abis.add(match[1]!)
  }
  if (abis.size > 16) return invalid('too many ABIs')
  return [...abis].sort()
}

async function inspect(handle: FileHandle, size: number): Promise<ApkMetadata> {
  const sha256 = await hashFile(handle, size)
  const layout = await readZipLayout(handle, size)
  const manifest = layout.entries.find(entry => entry.name === 'AndroidManifest.xml')
  if (!manifest) return invalid('AndroidManifest.xml is missing')
  if (layout.entries.some(entry => entry.name === 'AndroidManifest.xml' && entry !== manifest)) return invalid('duplicate AndroidManifest.xml')
  const manifestData = await readZipEntry(handle, size, manifest)
  const parsed = parseBinaryManifest(manifestData)
  const signingBlock = await readSigningBlock(handle, size, layout.centralDirectoryOffset)
  if (!signingBlock) return invalid('APK is not signed with v2 or v3 signing')
  const v2Signer = signingBlock.v2 ? await verifyScheme(handle, 'v2', signingBlock.v2, size, layout, signingBlock.offset) : null
  const v3Signer = signingBlock.v3 ? await verifyScheme(handle, 'v3', signingBlock.v3, size, layout, signingBlock.offset) : null
  if (v2Signer && v3Signer && v2Signer !== v3Signer) return invalid('v2 and v3 signer certificates differ')
  return {
    ...parsed,
    sizeBytes: size,
    sha256,
    signerSha256: v3Signer ?? v2Signer!,
    abis: abisFromEntries(layout.entries),
  }
}

export async function inspectApk(path: string): Promise<ApkMetadata> {
  const handle = await open(path, 'r')
  try {
    const stat = await handle.stat()
    if (!stat.isFile()) return invalid('not a regular file')
    if (stat.size < 22) return invalid('file is too small')
    if (stat.size > MAX_APK_BYTES) return invalid('file exceeds the APK size limit')
    return await inspect(handle, stat.size)
  } finally {
    await handle.close()
  }
}
