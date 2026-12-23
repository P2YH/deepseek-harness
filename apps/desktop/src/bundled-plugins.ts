/** Provision release-selected offline plugins without resolving packages on the network. */
import { createHash, randomUUID } from 'node:crypto'
import * as nodeFs from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { readProfileManifest } from '@deepseek-ai/dsh-app-boot'
import { extract as extractTar } from 'tar'

// Provision physical archives as bytes; Electron's node:fs treats .asar paths as virtual directories.
const { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync }
  = Object.hasOwn(process.versions, 'electron') ? createRequire(import.meta.url)('original-fs') as typeof nodeFs : nodeFs

interface BundledPlugin {
  readonly name: string
  readonly version: string
  readonly sha256: string
  readonly archiveOnly: boolean
  readonly updateExisting?: boolean
  readonly files: readonly { readonly path: string; readonly sha256: string }[]
  readonly electronFiles?: readonly { readonly path: string; readonly sha256: string }[]
}

interface PluginUpdate {
  plugin: BundledPlugin
  owned: string
  destination: string
  existing: boolean
  projected: boolean
  next: string
  previous?: string
  installed: boolean
}

/**
 * Read the explicit deployment inventory, rejecting paths outside its resource tree.
 * @param directory - Physical packaged plugin resources.
 * @returns Validated deployment records.
 */
export function readBundledPlugins(directory: string): readonly BundledPlugin[] {
  const value: unknown = JSON.parse(readFileSync(join(directory, 'plugins.json'), 'utf8'))
  if (typeof value !== 'object' || value === null || !('schemaVersion' in value) || (value.schemaVersion !== 1 && value.schemaVersion !== 2)
    || !('plugins' in value) || !Array.isArray(value.plugins) || value.plugins.length === 0) {
    throw new Error('desktop bundled plugins: invalid inventory')
  }
  const names = new Set<string>()
  return value.plugins.map((entry: unknown) => {
    if (typeof entry !== 'object' || entry === null || !('name' in entry) || typeof entry.name !== 'string'
      || !(entry.name === 'dsh-pet' || /^dsh-plugin-[a-z0-9-]+$/u.test(entry.name)) || names.has(entry.name)
      || !('version' in entry) || typeof entry.version !== 'string'
      || !('sha256' in entry) || typeof entry.sha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(entry.sha256)
      || 'updateExisting' in entry && typeof entry.updateExisting !== 'boolean'
      || !('files' in entry) || !Array.isArray(entry.files) || entry.files.length === 0) {
      throw new Error('desktop bundled plugins: invalid plugin record')
    }
    names.add(entry.name)
    const readFiles = (records: unknown) => {
      if (!Array.isArray(records) || !records.length) throw new Error('desktop bundled plugins: invalid file inventory')
      return records.map((file: unknown) => {
        if (typeof file !== 'object' || file === null || !('path' in file) || typeof file.path !== 'string'
          || file.path.includes('\\') || file.path.includes(':') || file.path.split('/').some(part => !part || part === '.' || part === '..')
          || !('sha256' in file) || typeof file.sha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(file.sha256)) {
          throw new Error('desktop bundled plugins: invalid file record')
        }
        return { path: file.path, sha256: file.sha256 }
      })
    }
    const files = readFiles(entry.files)
    const electronFiles = 'electronFiles' in entry ? readFiles(entry.electronFiles) : undefined
    if (entry.name === 'dsh-pet' ? !electronFiles?.some(file => file.path === 'electron.exe') : electronFiles !== undefined) {
      throw new Error('desktop bundled plugins: invalid pet Electron inventory')
    }
    return { name: entry.name, version: entry.version, sha256: entry.sha256, files, archiveOnly: value.schemaVersion === 2,
      ...electronFiles === undefined ? {} : { electronFiles },
      ...'updateExisting' in entry ? { updateExisting: entry.updateExisting as boolean } : {} }
  })
}

function writeJson(path: string, value: unknown): void {
  const temporary = `${path}.${randomUUID()}.tmp`
  writeFileSync(temporary, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 })
  renameSync(temporary, path)
}

function verifyArchive(source: string, plugin: BundledPlugin): void {
  if (createHash('sha256').update(readFileSync(join(source, 'plugin.tgz'))).digest('hex') !== plugin.sha256) {
    throw new Error(`desktop bundled plugins: archive mismatch for ${plugin.name}`)
  }
}

function verifyPlugin(source: string, plugin: BundledPlugin): void {
  const digest = (path: string): string => createHash('sha256').update(readFileSync(path)).digest('hex')
  verifyArchive(source, plugin)
  for (const file of plugin.files) {
    if (digest(join(source, 'package', ...file.path.split('/'))) !== file.sha256) {
      throw new Error(`desktop bundled plugins: file mismatch for ${plugin.name}/${file.path}`)
    }
  }
  const published = JSON.parse(readFileSync(join(source, 'package/package.json'), 'utf8')) as { name: string; version: string }
  if (published.name !== plugin.name || published.version !== plugin.version) throw new Error('desktop bundled plugins: package identity mismatch')
}

function unpackPlugin(directory: string, plugin: BundledPlugin): void {
  const files = new Set(plugin.files.map(file => `package/${file.path}`))
  const extracted = new Set<string>()
  extractTar({ file: join(directory, 'plugin.tgz'), cwd: directory, sync: true, strict: true, filter: (path, entry) => {
    const name = path.replace(/\/$/u, '')
    const parts = name.split('/')
    const type = 'type' in entry ? entry.type : undefined
    if (type === 'Directory' && parts[0] === 'package' && !name.includes('\\') && !name.includes(':')
      && parts.every(part => part !== '' && part !== '.' && part !== '..')) return true
    if (type !== 'File' || !files.has(name) || extracted.has(name)) {
      throw new Error(`desktop bundled plugins: unexpected archive entry for ${plugin.name}/${path}`)
    }
    extracted.add(name)
    return true
  } })
}

function verifyElectron(directory: string, files: NonNullable<BundledPlugin['electronFiles']>): void {
  for (const file of files) {
    if (createHash('sha256').update(readFileSync(join(directory, ...file.path.split('/')))).digest('hex') !== file.sha256) {
      throw new Error(`desktop bundled plugins: Electron file mismatch for ${file.path}`)
    }
  }
}

function petElectronManifestDigest(files: NonNullable<BundledPlugin['electronFiles']>): string {
  const hash = createHash('sha256')
  for (const file of files) hash.update(`${file.path}\0${file.sha256}\n`)
  return hash.digest('hex')
}

function seedPetElectron(home: string, directory: string, plugin: BundledPlugin): void {
  if (plugin.electronFiles === undefined) return
  const destination = join(home, 'electron')
  const markerPath = join(destination, '.electron-manifest-sha256')
  const expectedDigest = petElectronManifestDigest(plugin.electronFiles)
  const hasExecutable = existsSync(join(destination, 'electron.exe'))
  if (hasExecutable) {
    // Legacy/user-managed runtimes without a manifest marker, or runtimes already matching this release, are preserved.
    if (!existsSync(markerPath)) return
    const currentDigest = readFileSync(markerPath, 'utf8').trim()
    if (currentDigest === expectedDigest) return
  } else if (pathExists(destination)) {
    throw new Error('desktop bundled plugins: existing pet Electron runtime is incomplete')
  }
  const source = join(directory, plugin.name, 'electron')
  mkdirSync(home, { recursive: true })
  const temporary = `${destination}.${randomUUID()}.tmp`
  const backup = hasExecutable ? `${destination}.old.${randomUUID()}` : undefined
  try {
    cpSync(source, temporary, { recursive: true })
    // Verify the copied tree. This also detects a source change during the copy,
    // while avoiding a second full hash pass over the packaged runtime first.
    verifyElectron(temporary, plugin.electronFiles)
    writeFileSync(join(temporary, '.electron-manifest-sha256'), `${expectedDigest}\n`, 'utf8')
    if (backup !== undefined) renameSync(destination, backup)
    try {
      renameSync(temporary, destination)
    } catch (error) {
      if (backup !== undefined && !pathExists(destination) && pathExists(backup)) renameSync(backup, destination)
      throw error
    }
    if (backup !== undefined) rmSync(backup, { recursive: true, force: true })
  } finally {
    rmSync(temporary, { recursive: true, force: true })
  }
}

/**
 * Verify archives, legacy extracted plugins and the optional pet runtime after installer assembly.
 * @param directory - Physical resources copied by Electron Builder.
 */
export function verifyBundledPlugins(directory: string): void {
  for (const plugin of readBundledPlugins(directory)) {
    const source = join(directory, plugin.name)
    if (plugin.archiveOnly) {
      verifyArchive(source, plugin)
      if (pathExists(join(source, 'package'))) throw new Error(`desktop bundled plugins: duplicate extracted package for ${plugin.name}`)
    } else verifyPlugin(source, plugin)
    verifyElectron(join(directory, plugin.name, 'electron'), plugin.electronFiles ?? [])
  }
}

function pathExists(path: string): boolean {
  try { lstatSync(path); return true }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false; throw error }
}

/**
 * Install missing bundles and apply explicitly selected updates under the caller's profile lock.
 * Updates back up installed plugins and profile metadata; activation and prior removal choices survive.
 * Without updateExisting, existing dependencies remain unchanged. Failed commits restore prior projections and metadata.
 * Archive-only resources are extracted and verified in a temporary profile directory before publication.
 * Extraction failure removes that temporary directory and leaves installed plugins and metadata unchanged.
 * @param profile - Initialized external Desktop profile.
 * @param directory - Physical self-contained npm archives, or legacy archives with extracted trees.
 * @param home - Harness home containing the pet's shared Electron runtime.
 */
export function seedBundledPlugins(profile: string, directory: string, home: string): void {
  const plugins = readBundledPlugins(directory)
  const manifestPath = join(profile, 'package.json')
  const manifest = readProfileManifest('dsh', profile)
  const dependencies = { ...manifest.dependencies }
  const bundles = [...manifest.dsh?.profile?.bundles ?? []]
  const receiptPath = join(profile, '.desktop-bundled-plugins.json')
  const receipt: unknown = existsSync(receiptPath) ? JSON.parse(readFileSync(receiptPath, 'utf8')) : []
  if (!Array.isArray(receipt) || receipt.some(name => typeof name !== 'string')) {
    throw new Error('desktop bundled plugins: invalid provisioning receipt')
  }
  const handled = new Set<string>(receipt as string[])
  const plans: PluginUpdate[] = []
  let includesWorkbench = false
  for (const plugin of plugins) {
    const existing = Object.hasOwn(dependencies, plugin.name)
    if (handled.has(plugin.name) && !existing) continue
    handled.add(plugin.name)
    if (existing && !plugin.updateExisting) continue
    // Keep native engine executable paths below Windows CreateProcess limits in ordinary user homes.
    const location = plugin.sha256.slice(0, 20)
    const owned = join(profile, '.desktop-bundles', location)
    const destination = join(profile, 'node_modules', plugin.name)
    const selected = `file:./.desktop-bundles/${location}/plugin.tgz`
    if (plugin.name === 'dsh-plugin-document-workbench-v2') includesWorkbench = true
    const projected = existsSync(destination) && lstatSync(destination).isSymbolicLink()
      && existsSync(join(owned, 'package')) && realpathSync(destination) === realpathSync(join(owned, 'package'))
    if (existing && dependencies[plugin.name] === selected && projected) continue
    if (!existing && pathExists(destination) && !projected) {
      throw new Error(`desktop bundled plugins: undeclared package already exists: ${plugin.name}`)
    }
    plans.push({ plugin, owned, destination, existing, projected, next: `${destination}.${randomUUID()}.tmp`, installed: false })
    dependencies[plugin.name] = selected
    if (!existing && !bundles.includes(plugin.name)) bundles.push(plugin.name)
  }
  // Retire only Desktop-provisioned V1 previews. Their archives and user-installed plugins stay intact.
  const replacesPreviews = includesWorkbench && bundles.includes('dsh-plugin-document-workbench-v2')
  const activeBundles = replacesPreviews ? bundles.filter(name =>
    !/^dsh-plugin-(?:document|spreadsheet|presentation|pdf)-editor$/u.test(name)
    || !handled.has(name) || !/^file:\.\/\.desktop-bundles\/[a-f0-9]{20}\/plugin\.tgz$/u.test(dependencies[name] ?? '')
    || plugins.some(plugin => plugin.name === name)) : bundles
  const retired = activeBundles.length !== bundles.length
  const pet = plugins.find(plugin => plugin.name === 'dsh-pet')
  if (pet !== undefined && Object.hasOwn(dependencies, pet.name)) seedPetElectron(home, directory, pet)
  // The staged copy is verified before it is published, so a source mutation
  // during copying is rejected without changing the installed projection.
  for (const plan of plans) {
    if (!existsSync(plan.owned)) {
      mkdirSync(join(profile, '.desktop-bundles'), { recursive: true })
      const stage = `${plan.owned}.${randomUUID()}.tmp`
      const source = join(directory, plan.plugin.name)
      try {
        cpSync(source, stage, { recursive: true, filter: path => path !== join(source, 'electron') })
        if (plan.plugin.archiveOnly) {
          verifyArchive(stage, plan.plugin)
          unpackPlugin(stage, plan.plugin)
        }
        verifyPlugin(stage, plan.plugin)
        renameSync(stage, plan.owned)
      } finally {
        rmSync(stage, { recursive: true, force: true })
      }
    } else verifyPlugin(plan.owned, plan.plugin)
  }
  const originalManifest = readFileSync(manifestPath)
  const originalReceipt = existsSync(receiptPath) ? readFileSync(receiptPath) : undefined
  const backup = retired || plans.some(plan => plan.existing)
    ? join(profile, '.desktop-plugin-backups', `${new Date().toISOString().replace(/[:.]/gu, '-')}-${randomUUID()}`) : undefined
  if (backup !== undefined) {
    mkdirSync(join(backup, 'node_modules'), { recursive: true })
    for (const file of ['package.json', 'pnpm-lock.yaml', 'cordis.yml', 'cordis.patch.yml', '.desktop-bundled-plugins.json']) {
      if (existsSync(join(profile, file))) cpSync(join(profile, file), join(backup, file))
    }
  }
  try {
    for (const plan of plans) {
      if (plan.projected) continue
      mkdirSync(join(profile, 'node_modules'), { recursive: true })
      symlinkSync(join(plan.owned, 'package'), plan.next, process.platform === 'win32' ? 'junction' : 'dir')
      if (pathExists(plan.destination)) {
        if (backup === undefined) throw new Error(`desktop bundled plugins: destination changed: ${plan.plugin.name}`)
        const previous = join(backup, 'node_modules', plan.plugin.name)
        renameSync(plan.destination, previous)
        plan.previous = previous
      }
      renameSync(plan.next, plan.destination)
      plan.installed = true
    }
    if (plans.length || retired) {
      writeJson(manifestPath, {
        ...manifest,
        dependencies,
        dsh: { ...manifest.dsh, profile: { ...manifest.dsh?.profile, bundles: activeBundles } },
      })
    }
    if (handled.size !== receipt.length) writeJson(receiptPath, [...handled])
  } catch (error) {
    const failures: unknown[] = [error]
    for (const plan of plans.toReversed()) {
      try {
        if (plan.installed) unlinkSync(plan.destination)
        if (plan.previous !== undefined) renameSync(plan.previous, plan.destination)
      } catch (rollbackError) { failures.push(rollbackError) }
    }
    try {
      writeFileSync(manifestPath, originalManifest)
      if (originalReceipt !== undefined) writeFileSync(receiptPath, originalReceipt)
      else if (existsSync(receiptPath)) unlinkSync(receiptPath)
    } catch (rollbackError) { failures.push(rollbackError) }
    if (failures.length > 1) throw new AggregateError(failures, `desktop bundled plugins: rollback incomplete; backup: ${backup ?? profile}`)
    throw error
  } finally {
    for (const plan of plans) if (pathExists(plan.next)) unlinkSync(plan.next)
  }
}
