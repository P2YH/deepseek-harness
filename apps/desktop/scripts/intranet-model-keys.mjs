/** Resolve the explicit private model-key input for an intranet Desktop package. */
import { readFileSync } from 'node:fs'
import { resolveDesktopDistributionMode } from './desktop-distribution-mode.mjs'

/**
 * Validate an opt-in deployment file without including its contents in diagnostics.
 * @param {NodeJS.ProcessEnv} environment File-owned packaging settings.
 * @returns {string | undefined} Validated file path, absent for packages without deployment keys.
 */
export function resolveIntranetModelKeysFile(environment) {
  const path = environment.DSH_DESKTOP_INTRANET_MODEL_KEYS_FILE
  if (path === undefined || path === '') return undefined
  if (resolveDesktopDistributionMode(environment) !== 'intranet') {
    throw new Error('desktop package: model deployment keys require intranet mode')
  }
  readIntranetModelKeysFile(path)
  return path
}

/**
 * Read the Dizhi credential for the installer. Legacy input files can carry retired Hezhi entries.
 * @param {string} path Private deployment JSON file.
 * @returns {{ version: 1, refs: { DIZHI_API_KEY: string } }} Deployment payload for the shipped model.
 */
export function readIntranetModelKeysFile(path) {
  try {
    const value = JSON.parse(readFileSync(path, 'utf8'))
    const refs = value?.refs
    if (value?.version !== 1 || Object.keys(value).length !== 2 || refs === null || typeof refs !== 'object' || Array.isArray(refs)
      || Object.keys(refs).some(ref => !['DIZHI_API_KEY', 'HEZHI_DSV4_API_KEY', 'HEZHI_API_KEY'].includes(ref))
      || typeof refs.DIZHI_API_KEY !== 'string' || !/^[A-Za-z0-9._~+/-]+=*$/u.test(refs.DIZHI_API_KEY)) throw Error()
    return { version: 1, refs: { DIZHI_API_KEY: refs.DIZHI_API_KEY } }
  } catch {
    throw new Error('desktop package: invalid intranet model deployment file')
  }
}
