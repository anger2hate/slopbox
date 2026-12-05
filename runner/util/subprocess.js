/* Pure, dependency-free capture helpers shared by the internal subprocess wrappers
 * (docker/git/openssl). Handles chunk boundaries, CRLF, final partial lines, and malformed
 * input encoding explicitly (spec §3.1); neither buffers unbounded output nor depends on
 * Execa's own verbose formatting.
 */
import {StringDecoder} from 'node:string_decoder'

// A rolling byte buffer that retains at most `maxBytes` (the tail of a stream).
export function createBoundedBuffer(maxBytes = 4000) {
  let tail = ''
  return {
    write(chunk) {
      tail += chunk.toString('utf8')
      if (tail.length > maxBytes) tail = tail.slice(-maxBytes)
    },
    toString() {
      return tail
    },
    get value() {
      return tail
    }
  }
}

/* A line decoder that emits complete lines as (implicit) `\n` arrives, handling `\r\n`,
 * a lone `\r`, a final unterminated partial line, and split multibyte sequences. */
export function createLineBuffer(onLine) {
  const decoder = new StringDecoder('utf8')
  let pending = ''

  function flushLines() {
    // Normalize CRLF and stray CR to a single logical newline, then split.
    const normalized = pending.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
    const parts = normalized.split('\n')
    // All but the last are complete lines.
    pending = parts.pop()
    for (const line of parts) onLine(line)
  }

  return {
    write(chunk) {
      pending += decoder.write(chunk)
      flushLines()
    },
    end() {
      pending += decoder.end()
      flushLines()
      if (pending !== '') {
        onLine(pending)
        pending = ''
      }
    }
  }
}
