import { describe, expect, it, vi } from 'vitest'
import { DocumentCheck } from '../src/classification.ts'

function setup() {
  const confirmDocument = vi.fn(async (): Promise<'yes' | 'no' | 'unknown' | 'cancel'> => 'yes')
  const audit = vi.fn(async () => {})
  return { check: new DocumentCheck({ confirmDocument, audit }), confirmDocument, audit }
}

describe('local document admission', () => {
  it.each(['【机 密】.txt', '内部资料.txt', '核心商密.txt', '【内部】说明.txt', '绝\u200b密.txt'])('blocks %s before parsing', async (name) => {
    const { check, confirmDocument } = setup()
    await expect(check.require(name, 'chat')).rejects.toThrow('受限')
    expect(confirmDocument).not.toHaveBeenCalled()
  })

  it.each(['no', 'unknown', 'cancel'] as const)('requires a fresh decision after %s', async (choice) => {
    const { check, confirmDocument, audit } = setup()
    confirmDocument.mockResolvedValueOnce(choice)
    await expect(check.require('[非密]项目.txt', 'chat')).rejects.toThrow('未确认')
    await check.require('[非密]项目.txt', 'chat')
    expect(confirmDocument).toHaveBeenCalledTimes(2)
    expect(JSON.stringify(audit.mock.calls)).not.toMatch(/项目|结构/u)
    expect(audit).toHaveBeenLastCalledWith(expect.objectContaining({ choice: 'yes', result: 'approved' }))
  })

  it.each(['[非密]汇报.pptx', '内部结构.xlsx', '扫描件.pdf', 'file.docx', 'image.png', '项目.zip'])('uses only the original name for %s', async (name) => {
    const { check, confirmDocument } = setup()
    await check.require(name, 'office')
    expect(confirmDocument).toHaveBeenCalledWith(name, 'office', undefined)
  })

  it.each(['', '  ', 'folder/path.txt'])('rejects missing or invalid names', async (name) => {
    const { check, confirmDocument } = setup()
    await expect(check.require(name, 'chat')).rejects.toThrow('文件名')
    expect(confirmDocument).not.toHaveBeenCalled()
  })

  it('does not authorize an aborted decision or a failed audit', async () => {
    const { check, confirmDocument, audit } = setup()
    const controller = new AbortController()
    confirmDocument.mockImplementationOnce(async () => { controller.abort(); return 'yes' })
    await expect(check.require('x.md', 'chat', controller.signal)).rejects.toThrow()
    audit.mockRejectedValueOnce(new Error('disk unavailable'))
    await expect(check.require('x.md', 'chat')).rejects.toThrow('无法记录')
  })
})
