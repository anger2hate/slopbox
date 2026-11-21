import {readFile, mkdtemp, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {describe, expect, it} from 'vitest'

import {caDir, ensureBoxCa} from '#runner/lib/ca.js'

describe('ensureBoxCa', () => {
  it('generates a CA key + cert and reuses them across calls', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'slopbox-ca-'))
    const box = {host: {state_path: join(dir, '.slopbox')}}
    try {
      const first = await ensureBoxCa(box)
      expect(first.key).toContain('PRIVATE KEY')
      expect(first.cert).toContain('CERTIFICATE')

      // Both materialized on disk under <box>/.slopbox/ca.
      expect(await readFile(join(caDir(box), 'ca.key'), 'utf8')).toBe(first.key)
      expect(await readFile(join(caDir(box), 'ca.crt'), 'utf8')).toBe(first.cert)

      // Re-calling returns the identical material (no regeneration).
      const second = await ensureBoxCa(box)
      expect(second.key).toBe(first.key)
      expect(second.cert).toBe(first.cert)
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  })
})
