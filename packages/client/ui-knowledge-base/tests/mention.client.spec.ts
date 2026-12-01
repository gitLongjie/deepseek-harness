/** `@` knowledge-base source: listing, chip insert, and model text. */
import { describe, expect, it, vi } from 'vitest'
import { decodeKnowledgeMention, knowledgeMentionSource } from '../src/client/mention.ts'

const BASES = [
  { id: 'kb-1', name: '产品文档' },
  { id: 'kb-2', name: '会议记录' },
]

function source(list = vi.fn(async () => BASES)) {
  const bound: { sessionId: string; id: string; name: string }[] = []
  const mention = knowledgeMentionSource({
    listBases: list,
    bind: (sessionId, base) => { bound.push({ sessionId, ...base }) },
    prompt: base => `only ${base.name} ${base.id}`,
    section: () => '知识库',
  })
  return { mention, bound, list }
}

describe('knowledge @ source', () => {
  it('lists matching bases and inserts the picked one', async () => {
    const { mention, bound, list } = source()
    const signal = new AbortController().signal
    const items = await mention.candidates({ sessionId: 's-1' }, { query: '产品', signal })
    expect(items.map(item => item.name)).toEqual(['产品文档'])
    expect(items[0]?.section).toBe('知识库')

    const again = await mention.candidates({ sessionId: 's-1' }, { query: '', signal })
    expect(again).toHaveLength(2)
    expect(list).toHaveBeenCalledOnce()

    const picked = mention.onPick({ candidate: items[0]!, session: { sessionId: 's-1' } })
    expect(bound).toEqual([{ sessionId: 's-1', id: 'kb-1', name: '产品文档' }])
    expect(picked?.insert.label).toBe('产品文档')
    expect(picked?.insert.clipboardText).toBe('@产品文档')
    await expect(mention.codec.serialize(picked!.insert.ref, signal)).resolves.toBe('only 产品文档 kb-1')
  })

  it('skips a quoted file token and an unknown reference', async () => {
    const { mention } = source()
    const signal = new AbortController().signal
    await expect(mention.candidates({ sessionId: 's-1' }, { query: 'a/b', quoted: true, signal })).resolves.toEqual([])
    expect(mention.onPick({ candidate: { value: 'not-json' }, session: { sessionId: 's-1' } })).toBeUndefined()
    expect(decodeKnowledgeMention('{')).toBeUndefined()
    await expect(mention.codec.serialize('kb-raw', signal)).resolves.toBe('kb-raw')
  })
})
