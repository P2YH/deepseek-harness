import { expect, it } from 'vitest'
import { createElectronBuilderConfig } from '../scripts/electron-builder-config.mjs'
import { knowledgeLoginOrigin, knowledgeOrigin } from '../src/knowledge-origin.ts'

const env = { DSH_DESKTOP_APP_ID: 'com.xiaoyou.assistant', DSH_DISTRIBUTION_MODE: 'intranet', DSH_DESKTOP_UNSIGNED: '1' }
const local = 'http://127.0.0.1:17380'

it('pins the knowledge login destination in an intranet package', () => {
  const config = createElectronBuilderConfig({ ...env, DSH_DESKTOP_KNOWLEDGE_WORKBENCH_ORIGIN: 'https://kb.example.org/' }, 'win32', 'x64')
  expect(config.extraMetadata).not.toHaveProperty('dshOutlineAccountLogin')
  const runtime = { DSH_DESKTOP_KNOWLEDGE_WORKBENCH_ORIGIN: local }
  expect(knowledgeLoginOrigin(config.extraMetadata, runtime)).toBe('https://kb.example.org')
  expect(knowledgeLoginOrigin(undefined, runtime)).toBe(local)
  expect(knowledgeLoginOrigin({}, runtime)).toBeUndefined()
  expect(() => createElectronBuilderConfig({ ...env, ...runtime, DSH_DISTRIBUTION_MODE: 'standard' }, 'win32', 'x64')).toThrow(/intranet/u)
})

it('maps legacy login flags to the standalone service, never to Outline', () => {
  const config = createElectronBuilderConfig({ ...env, DSH_DESKTOP_OUTLINE_LOGIN: '1' }, 'win32', 'x64')
  expect(config.extraMetadata.dshKnowledgeWorkbenchOrigin).toBe(local)
  expect(knowledgeLoginOrigin({ dshOutlineAccountLogin: true }, {})).toBe(local)
  expect(knowledgeLoginOrigin(undefined, {})).toBeUndefined()
})

it.each(['', 'http://kb.example.org', 'http://127.0.0.1.example.org', 'https://user@host',
  'https://host/path', 'https://host?query', 'https://host#fragment', 'file:///secret', 'http://localhost:0'])(
  'rejects unsafe or ambiguous knowledge origin %s', (value) => {
    expect(() => knowledgeOrigin(value)).toThrow(/knowledge service/u)
    expect(() => knowledgeLoginOrigin({ dshKnowledgeWorkbenchOrigin: value, dshOutlineAccountLogin: true }, {})).toThrow()
  })
