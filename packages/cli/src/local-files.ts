import { constants, closeSync, fstatSync, lstatSync, openSync, readSync, realpathSync, statSync } from 'node:fs'
import path from 'node:path'
import { platform } from 'node:process'

export class InputError extends Error {}

export const JSON_BYTE_LIMIT = 256 * 1024
type FileRole = 'Baseline' | 'Candidate' | 'Config' | 'Schema' | 'Fixture'

function isWithin(root: string, target: string): boolean {
  const relative = path.relative(root, target)
  return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative)
}

export class LocalFiles {
  private readonly root: string

  constructor(directory: string) {
    this.root = realpathSync(directory)
  }

  read(name: string, role: FileRole, maxBytes: number, options: { base?: string; optional?: boolean } = {}) {
    const windows = platform === 'win32'
    const parts = name.split(/[\\/]/)
    const localPath = windows ? name.replace(/^[a-z]:[\\/]/i, '') : name
    if (!name || /[\p{Cc}\p{Cf}]/u.test(name) || parts.includes('..')
      || /^[\\/]{2}/.test(name) || localPath.includes(':')
      || (windows && (parts.some(part => part !== '.' && /[ .]$/.test(part))
        || parts.some(part => /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(part))))) {
      throw new InputError(role + ' path must name a local file within the working directory')
    }
    const requested = path.resolve(options.base ?? this.root, name)
    if (!isWithin(this.root, requested)) {
      throw new InputError(role + ' path must stay within the working directory')
    }

    let target: string
    try {
      if (options.optional && !lstatSync(requested, { throwIfNoEntry: false })) return undefined
      target = realpathSync(requested)
    } catch {
      throw new InputError(role + ' file could not be resolved')
    }
    if (!isWithin(this.root, target)) {
      throw new InputError(role + ' path resolves outside the working directory')
    }

    let fd: number | undefined
    try {
      const before = statSync(target, { bigint: true })
      if (!before.isFile()) throw new InputError(role + ' path must name a regular file')
      if (before.nlink !== 1n) throw new InputError(role + ' file must have a single hard link')
      if (before.size > maxBytes) throw new InputError(role + ' file exceeds the byte limit')
      fd = openSync(target, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
      const opened = fstatSync(fd, { bigint: true })
      const current = realpathSync(platform === 'linux' ? '/proc/self/fd/' + fd : target)
      const sameFile = before.dev === opened.dev && before.ino === opened.ino
      if (!opened.isFile() || opened.nlink !== 1n || !sameFile || current !== target) {
        throw new InputError(role + ' file changed while opening')
      }
      if (opened.size > maxBytes) throw new InputError(role + ' file exceeds the byte limit')
      const bytes = Buffer.alloc(Number(opened.size) + 1)
      let length = 0
      while (length < bytes.length) {
        const count = readSync(fd, bytes, length, bytes.length - length, null)
        if (count === 0) break
        length += count
      }
      if (length > maxBytes) throw new InputError(role + ' file exceeds the byte limit')
      const after = fstatSync(fd, { bigint: true })
      if (length !== Number(opened.size) || after.mtimeNs !== opened.mtimeNs || after.ctimeNs !== opened.ctimeNs) {
        throw new InputError(role + ' file changed while reading')
      }
      return { bytes: bytes.subarray(0, length), directory: path.dirname(requested) }
    } catch (error) {
      if (error instanceof InputError) throw error
      throw new InputError(role + ' file could not be read')
    } finally {
      if (fd !== undefined) closeSync(fd)
    }
  }

  required(name: string, role: FileRole, maxBytes: number, base?: string) {
    const file = this.read(name, role, maxBytes, base === undefined ? {} : { base })
    if (!file) throw new InputError(role + ' file is required')
    return file
  }
}

export function readJson(bytes: Uint8Array, role: 'Config' | 'Schema' | 'Fixture'): unknown {
  let text: string
  let value: unknown
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    value = JSON.parse(text)
  } catch {
    throw new InputError(role + ' file must contain valid UTF-8 JSON')
  }

  // The JSON is syntax-checked above. Scan its tokens to catch duplicate keys
  // before handing the decoded data to configuration or schema evaluation.
  const containers: (Set<string> | null)[] = []
  for (const match of text.matchAll(/"[^"\\]*(?:\\[\s\S][^"\\]*)*"|[{}[\]]/g)) {
    const token = match[0]
    if (token === '{' || token === '[') {
      containers.push(token === '{' ? new Set() : null)
      if (containers.length > 128) throw new InputError(role + ' file exceeds the JSON nesting limit')
    } else if (token === '}' || token === ']') {
      containers.pop()
    } else {
      const keys = containers.at(-1)
      if (!keys) continue
      let end = match.index + token.length
      while (/[ \t\r\n]/.test(text[end] ?? '')) end++
      if (text[end] !== ':') continue
      const key: string = JSON.parse(token)
      if (keys.has(key)) throw new InputError(role + ' file contains a duplicate JSON key')
      keys.add(key)
    }
  }
  return value
}
