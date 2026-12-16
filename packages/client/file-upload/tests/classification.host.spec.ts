import { describe, expect, it, vi } from 'vitest'
import { DocumentCheck } from '../src/classification.ts'

function setup() {
  const confirmDocument = vi.fn(async () => [0])
  const audit = vi.fn(async () => {})
  return { check: new DocumentCheck({ confirmDocument, audit }), confirmDocument, audit }
}

describe('local document admission', () => {
  it.each(['【机 密】.txt', '内部资料.txt', '核心商密.txt', '【内部】说明.txt', '绝\u200b密.txt'])('blocks %s before parsing', async (name) => {
    const { check, confirmDocument } = setup()
    await expect(check.require(name, 'chat')).rejects.toThrow('受限')
    expect(confirmDocument).not.toHaveBeenCalled()
  })

  it('requires a fresh decision after cancellation', async () => {
    const { check, confirmDocument, audit } = setup()
    confirmDocument.mockResolvedValueOnce([])
    await expect(check.require('[非密]项目.txt', 'chat')).rejects.toThrow('未确认')
    await check.require('[非密]项目.txt', 'chat')
    expect(confirmDocument).toHaveBeenCalledTimes(2)
    expect(JSON.stringify(audit.mock.calls)).not.toMatch(/项目|结构/u)
    expect(audit).toHaveBeenLastCalledWith(expect.objectContaining({ choice: 'yes', result: 'approved' }))
  })

  it.each(['[非密]汇报.pptx', '内部结构.xlsx', '扫描件.pdf', 'file.docx', 'image.png', '项目.zip'])('uses only the original name for %s', async (name) => {
    const { check, confirmDocument } = setup()
    await check.require(name, 'office')
    expect(confirmDocument).toHaveBeenCalledWith([{ name, reason: null }], 'office', undefined)
  })

  it.each(['', '  ', 'folder/path.txt'])('rejects missing or invalid names', async (name) => {
    const { check, confirmDocument } = setup()
    await expect(check.require(name, 'chat')).rejects.toThrow('文件名')
    expect(confirmDocument).not.toHaveBeenCalled()
  })

  it('prompts once and issues only selected, name-bound, one-use tickets', async () => {
    const { check, confirmDocument } = setup()
    confirmDocument.mockResolvedValueOnce([0, 1])
    const tickets = await check.select(['a.pdf', '机密.xlsx', 'c.pdf'], 'office', 'workspace')
    expect(tickets).toEqual([expect.any(String), null, null])
    expect(() => check.consume('renamed.pdf', 'workspace', tickets[0])).toThrow('重新选择')
    expect(() => check.consume('a.pdf', 'other', tickets[0])).toThrow('重新选择')
    check.consume('a.pdf', 'workspace', tickets[0])
    expect(() => check.consume('a.pdf', 'workspace', tickets[0])).toThrow('重新选择')
    expect(confirmDocument).toHaveBeenCalledTimes(1)
  })

  it('rejects expired approvals without reopening the picker', async () => {
    const { check, confirmDocument } = setup()
    const [id] = await check.select(['a.pdf'], 'chat', 'session')
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 3_600_000)
    try {
      expect(() => check.consume('a.pdf', 'session', id)).toThrow('重新选择')
      expect(confirmDocument).toHaveBeenCalledTimes(1)
    } finally {
      clock.mockRestore()
    }
  })

  it('does not authorize an aborted decision or a failed audit', async () => {
    const { check, confirmDocument, audit } = setup()
    const controller = new AbortController()
    confirmDocument.mockImplementationOnce(async () => { controller.abort(); return [0] })
    await expect(check.require('x.md', 'chat', controller.signal)).rejects.toThrow()
    audit.mockRejectedValueOnce(new Error('disk unavailable'))
    await expect(check.require('x.md', 'chat')).rejects.toThrow('无法记录')
  })
})
