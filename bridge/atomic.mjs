/**
 * Write a file whole: to a temporary file, then renamed over the real one, so
 * a crash mid-write never leaves half a file.
 *
 * On Windows the rename now and then fails with EPERM, EBUSY or EACCES when
 * something (the antivirus, the search indexer, an editor) has the file open
 * for a moment. Measured on Rafa's PC: two in ten runs of the notes test. A
 * few short retries clear it.
 */

import { renameSync, writeFileSync } from 'node:fs'

const RETRY_CODES = new Set(['EPERM', 'EBUSY', 'EACCES'])
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)

export function writeAtomic(path, text) {
  const tmp = `${path}.tmp`
  writeFileSync(tmp, text, 'utf8')
  for (let attempt = 0; ; attempt++) {
    try {
      renameSync(tmp, path)
      return
    } catch (err) {
      if (!RETRY_CODES.has(err?.code) || attempt >= 8) throw err
      sleep(15 * (attempt + 1))
    }
  }
}
