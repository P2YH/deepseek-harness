/** The standalone service's default listener, also used by older intranet manifests. */
export const localKnowledgeOrigin = 'http://127.0.0.1:17380'

/**
 * Validate the credential destination before packaging or opening the login window.
 * @param input Bare service origin, with an optional trailing slash.
 * @returns A canonical HTTPS origin, or HTTP for a loopback listener only.
 */
export function knowledgeOrigin(input: unknown): string {
  const value = typeof input === 'string' ? input.trim() : ''
  const url = URL.parse(value)
  if (!url || !/^https?:\/\/[^/?#@\\\s]+\/?$/iu.test(value) || url.port === '0'
    || (url.protocol !== 'https:' && !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname))) {
    throw new Error('Expected an HTTPS knowledge service origin or loopback HTTP')
  }
  return url.origin
}

/**
 * Only the development shell reads runtime overrides. Installed builds pin the destination
 * in their manifest so a launch environment cannot redirect passwords.
 * @param manifest Packaged metadata, or undefined in development.
 * @param env Development or packaging environment; ignored for installed builds.
 * @returns The configured origin, or undefined for desktops without knowledge login.
 */
export function knowledgeLoginOrigin(manifest: object | undefined, env: NodeJS.ProcessEnv): string | undefined {
  if (manifest !== undefined) {
    if ('dshKnowledgeWorkbenchOrigin' in manifest) return knowledgeOrigin(manifest.dshKnowledgeWorkbenchOrigin)
    return 'dshOutlineAccountLogin' in manifest && manifest.dshOutlineAccountLogin === true ? localKnowledgeOrigin : undefined
  }
  if (env.DSH_DESKTOP_KNOWLEDGE_WORKBENCH_ORIGIN !== undefined) return knowledgeOrigin(env.DSH_DESKTOP_KNOWLEDGE_WORKBENCH_ORIGIN)
  return env.DSH_DESKTOP_OUTLINE_LOGIN === '1' ? localKnowledgeOrigin : undefined
}
