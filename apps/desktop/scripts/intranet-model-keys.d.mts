/** Validate an explicitly supplied private deployment file without logging its contents. */
export function resolveIntranetModelKeysFile(environment: NodeJS.ProcessEnv): string | undefined

/** Read the deployment payload for the only bundled model. */
export function readIntranetModelKeysFile(path: string): { version: 1; refs: { DIZHI_API_KEY: string } }
