/**
 * Regression guard for the package manifest against DSH's real compatibility
 * preflight (`evaluatePluginCompatibility` from `@deepseek-ai/dsh-app-boot`).
 *
 * Prior to the 0.3.x adaptation, the range lived under `dsh.engines.dsh` — a
 * field `dsh-app-boot` never reads (it inspects top-level `engines.dsh` and
 * otherwise falls back to `@deepseek-ai/dsh*` peerDependencies). Pinning the
 * check against the launcher's own evaluator guarantees both the field
 * placement and the prerelease-aware SemVer bounds.
 * @module tests/manifest-compatibility
 */

import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import { evaluatePluginCompatibility, readPluginMeta } from '@deepseek-ai/dsh-app-boot'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const manifest = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')) as {
  engines?: Record<string, unknown>
  dsh?: Record<string, unknown>
  peerDependencies?: Record<string, unknown>
}

describe('package.json DSH compatibility manifest', () => {
  it('declares top-level engines.dsh rather than an ignored dsh.engines field', () => {
    expect(typeof manifest.engines?.dsh).toBe('string')
    expect(manifest.dsh).not.toHaveProperty('engines')
  })

  it('admits supported 0.1.x, 0.2.x, 0.3.x, and 0.4.x hosts (including prereleases)', () => {
    const supported = [
      '0.1.1-rc.2',
      '0.1.2-alpha.3',
      '0.1.7-rc.2',
      '0.2.0-rc.2',
      '0.2.1-rc.5',
      '0.2.2-rc.5',
      '0.2.3-alpha.4',
      '0.2.3',
      '0.3.0-alpha.1',
      '0.3.0-rc.1',
      '0.3.0-rc.4',
      '0.3.0-rc.5',
      '0.3.0',
      '0.3.9',
      '0.4.0-alpha.1',
      '0.4.0-rc.1',
      '0.4.0',
      '0.4.9',
    ]
    for (const version of supported) {
      expect(evaluatePluginCompatibility(manifest, {}, version), `expected ${version} to be admitted`).toBeUndefined()
    }
  })

  it('refuses hosts below the floor or on an unverified 0.5.x line (including 0.5.0 prereleases)', () => {
    const unsupported = ['0.1.0', '0.1.1-rc.1', '0.5.0-alpha.1', '0.5.0-rc.1', '0.5.0']
    for (const version of unsupported) {
      const verdict = evaluatePluginCompatibility(manifest, {}, version)
      expect(verdict, `expected ${version} to be refused`).toBeDefined()
      expect(verdict?.requirements).toHaveProperty(['engines.dsh'])
    }
  })

  it('accepts both React 18 (dsh <= 0.2.2) and React 19 (dsh >= 0.2.3-alpha.2) browser peers', () => {
    expect(manifest.peerDependencies?.react).toBe('^18.2.0 || ^19.0.0')
    expect(manifest.peerDependencies?.['react-dom']).toBe('^18.2.0 || ^19.0.0')
  })

  it('exposes valid DSH Plugin Manager metadata, locales, and SVG icon', () => {
    expect(manifest.dsh?.manifestVersion).toBe(1)
    const meta = readPluginMeta('dsh-prompt-enhance', pathToFileURL(resolve(root, 'package.json')).href)
    expect(meta).toBeDefined()
    expect(meta?.error).toBeUndefined()
    expect(meta?.title).toMatchObject({ en: 'Prompt enhance', zh: '提示词增强' })
    expect(meta?.description).toMatchObject({
      en: expect.stringContaining('Ctrl+Alt+E'),
      zh: expect.stringContaining('Ctrl+Alt+E'),
    })
    expect(typeof meta?.icon).toBe('string')
    expect(meta?.icon?.startsWith('data:image/svg+xml;base64,')).toBe(true)
  })
})
