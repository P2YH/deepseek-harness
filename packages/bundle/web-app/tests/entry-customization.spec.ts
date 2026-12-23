/** Plugin shortcuts in the shipped sidebar and Conversation menus. */
import { fileURLToPath } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import { loadOverlayPatches } from '@deepseek-ai/dsh-app-boot'
import { expect, it, onTestFinished } from 'vitest'

it.each(['standard', 'intranet'] as const)('applies plugin menu availability in %s mode', async (mode) => {
  const rows = loadOverlayPatches('plugin-menus', fileURLToPath(new URL('../cordis.patch.yml', import.meta.url)))
    .flatMap(patch => patch.insert ?? [])
  const menus = rows.filter(row => row.name === '@deepseek-ai/dsh-client-ui-entry-customization')
  expect(menus).toHaveLength(1)
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  ctx.provide('distributionMode', mode)
  ctx.baseUrl = 'file:///'
  await ctx.plugin(Loader).await()
  // Only the Loader's activation decision matters for the browser plugin.
  ctx.loader.builtins.menus = { apply() {} }
  await ctx.loader.root.update([{ ...menus[0]!, name: 'cordis:menus' }])
  await ctx.loader.await()
  const entry = ctx.loader.resolve('entry-customization')
  expect(entry.disabled).toBe(mode === 'intranet')
  expect(entry.fiber !== undefined).toBe(mode === 'standard')
})
