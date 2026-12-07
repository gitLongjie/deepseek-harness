import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deflateRawSync } from 'node:zlib'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { CredentialProvider } from '@deepseek-ai/dsh-credentials'
import type {
  CredentialInfo, CredentialKey, CredentialRecord, CredentialRecordEntry, CredentialRecordInfo, CredentialRef,
} from '@deepseek-ai/dsh-credentials'
import type { KnowledgeBaseId, KnowledgeDocumentId } from '@deepseek-ai/dsh-kb'
import { DSH_LAUNCH_ENVIRONMENT_KEY, createLaunchEnvironmentSnapshot } from '@deepseek-ai/dsh-launch-environment'
import ImaKnowledgeBase, { ImaKnowledgeBaseError } from '../src/index.ts'
import type { Config } from '../src/index.ts'

const io = vi.hoisted(() => ({
  readFileSync: (_path: string, _encoding: BufferEncoding): string => {
    throw new Error('fs mock not installed')
  },
}))

vi.mock('node:fs', async () => {
  const actual = await vi.importActual<typeof import('node:fs')>('node:fs')
  io.readFileSync = (path, encoding) => actual.readFileSync(path, encoding)
  return {
    ...actual,
    readFileSync: (path: string, encoding: BufferEncoding) => io.readFileSync(path, encoding),
  }
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

class MapCredentials extends CredentialProvider {
  constructor(ctx: Context, private readonly values: Readonly<Record<string, string>>) {
    super(ctx)
  }

  override resolve(ref: CredentialRef): Promise<{ value: string; source: 'test' } | undefined> {
    const value = this.values[ref]
    return Promise.resolve(value === undefined ? undefined : { value, source: 'test' })
  }

  override describe(): Promise<CredentialInfo> {
    return Promise.resolve({ configured: false, writable: true })
  }

  override set(): Promise<void> {
    return Promise.resolve()
  }

  override unset(): Promise<void> {
    return Promise.resolve()
  }

  override readRecord(): Promise<CredentialRecord | undefined> {
    return Promise.resolve(undefined)
  }

  override describeRecord(): Promise<CredentialRecordInfo> {
    return Promise.resolve({ configured: false, writable: true })
  }

  override listRecords(): Promise<readonly CredentialRecordEntry[]> {
    return Promise.resolve([])
  }

  override modifyRecord(
    _key: CredentialKey,
    _mutate: (current: CredentialRecord | undefined) => Promise<CredentialRecord | undefined>,
  ): Promise<CredentialRecord | undefined> {
    return Promise.resolve(undefined)
  }

  override deleteRecord(): Promise<void> {
    return Promise.resolve()
  }
}

function makeProvider(config: Config = {}, values: Readonly<Record<string, string>> = {
  IMA_OPENAPI_CLIENTID: 'client-1',
  IMA_OPENAPI_APIKEY: 'key-1',
}, env?: Record<string, string>) {
  const ctx = new Context()
  if (env !== undefined) {
    ctx.provide(DSH_LAUNCH_ENVIRONMENT_KEY, createLaunchEnvironmentSnapshot([{ source: 'process', values: env }]))
  }
  new MapCredentials(ctx, values)
  return new ImaKnowledgeBase(ctx, config)
}

function jsonResponse(body: string, status = 200): Response {
  return new Response(body, { status, headers: { 'content-type': 'application/json' } })
}

function ok(data: unknown): Response {
  return jsonResponse(JSON.stringify({ code: 0, msg: 'ok', data }))
}

interface Call {
  url: string
  body: Record<string, unknown>
  headers: Headers
}

function install(handler: (call: Call) => Response | Promise<Response>) {
  const calls: Call[] = []
  const fetchStub = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const headers = new Headers(init?.headers)
    let body: Record<string, unknown> = {}
    if (typeof init?.body === 'string' && init.body !== '') body = JSON.parse(init.body) as Record<string, unknown>
    const call = { url: String(url), body, headers }
    calls.push(call)
    return handler(call)
  })
  vi.stubGlobal('fetch', fetchStub)
  return calls
}

/** Copy bytes into an ArrayBuffer the Fetch `Response` body accepts. */
function responseBody(bytes: Uint8Array): ArrayBuffer {
  const copy = new ArrayBuffer(bytes.byteLength)
  new Uint8Array(copy).set(bytes)
  return copy
}

/** A one-entry zip with sizes in the local header, stored or deflated. */
function zipEntry(name: string, data: Uint8Array, method: 0 | 8): Uint8Array {
  const compressed = method === 0 ? data : deflateRawSync(data)
  const nameBytes = Buffer.from(name)
  const local = Buffer.alloc(30)
  local.writeUInt32LE(0x04034b50, 0)
  local.writeUInt16LE(method, 8)
  local.writeUInt32LE(compressed.length, 18)
  local.writeUInt32LE(data.length, 22)
  local.writeUInt16LE(nameBytes.length, 26)
  return new Uint8Array(Buffer.concat([local, nameBytes, compressed]))
}

const baseId = 'kb-1' as KnowledgeBaseId
const mediaId = 'media-1' as KnowledgeDocumentId

describe('kb-ima provider', () => {
  it('fails loud at load on a bad URL or credential reference', () => {
    expect(() => makeProvider({ baseUrl: 'not a url' })).toThrow(/baseUrl is not a valid URL/)
    expect(() => makeProvider({ baseUrl: 'ftp://ima.example' })).toThrow(/must be an http\(s\) URL/)
    expect(() => makeProvider({ webUiUrl: 'javascript:alert(1)' })).toThrow(/webUiUrl must be an http\(s\) URL/)
    expect(() => makeProvider({ clientIdEnv: 'not a name' })).toThrow(/must match/)
  })

  it('uses the public host, console, and default credential names', async () => {
    const calls = install(() => ok({
      addable_knowledge_base_list: [],
      is_end: true,
      info_list: [],
    }))
    const provider = makeProvider()
    expect(provider.webUi()).toBeNull()
    await expect(provider.list()).resolves.toEqual([])
    expect(calls[0]?.url).toBe('https://ima.qq.com/openapi/wiki/v1/get_addable_knowledge_base_list')
    expect(calls[0]?.headers.get('ima-openapi-clientid')).toBe('client-1')
    expect(calls[0]?.headers.get('ima-openapi-apikey')).toBe('key-1')
    expect(calls[1]?.url).toBe('https://ima.qq.com/openapi/wiki/v1/search_knowledge_base')
  })

  it('keeps explicit config above the environment', async () => {
    const calls = install(() => ok({ addable_knowledge_base_list: [], is_end: true, info_list: [] }))
    const provider = makeProvider({
      baseUrl: 'https://ima.example/root/',
      webUiUrl: 'https://ima.example/console',
      clientIdEnv: 'ACME_ID',
      apiKeyEnv: 'ACME_KEY',
    }, { ACME_ID: 'from-yml', ACME_KEY: 'from-yml-key' }, {
      IMA_OPENAPI_BASE_URL: 'https://env.example',
      IMA_OPENAPI_WEB_UI_URL: 'https://env.example/ui',
    })
    expect(provider.webUi()).toBe('https://ima.example/console')
    await provider.list()
    expect(calls[0]?.url).toBe('https://ima.example/root/openapi/wiki/v1/get_addable_knowledge_base_list')
    expect(calls[0]?.headers.get('ima-openapi-clientid')).toBe('from-yml')
  })

  it('resolves absent connection fields through the environment', async () => {
    install(() => ok({ addable_knowledge_base_list: [{ id: 'kb-9', name: '环境' }], is_end: true }))
    const provider = makeProvider({}, {
      ACME_ID: 'env-client',
      ACME_KEY: 'env-key',
    }, {
      IMA_OPENAPI_BASE_URL: 'https://env.example',
      IMA_OPENAPI_WEB_UI_URL: 'https://env.example/ui',
      IMA_OPENAPI_CLIENTID_ENV: 'ACME_ID',
      IMA_OPENAPI_APIKEY_ENV: 'ACME_KEY',
    })
    expect(provider.webUi()).toBe('https://env.example/ui')
    install(() => ok({
      addable_knowledge_base_list: [{ id: 'kb-9', name: '环境' }],
      is_end: true,
    }))
    // The first install was replaced. Re-bind and also answer the description call.
    const seen = install((call) => {
      if (call.url.endsWith('get_knowledge_base')) return ok({ infos: { 'kb-9': { description: '' } } })
      return ok({ addable_knowledge_base_list: [{ id: 'kb-9', name: '环境' }], is_end: true })
    })
    await expect(provider.list()).resolves.toEqual([{ id: 'kb-9', name: '环境' }])
    expect(seen[0]?.url).toBe('https://env.example/openapi/wiki/v1/get_addable_knowledge_base_list')
    expect(seen[0]?.headers.get('ima-openapi-clientid')).toBe('env-client')
  })

  it('pages bases, fills descriptions, and falls back when the addable list is empty', async () => {
    const provider = makeProvider()
    const calls = install((call) => {
      if (call.url.endsWith('get_addable_knowledge_base_list') && call.body.cursor === '') {
        return ok({
          addable_knowledge_base_list: [{ id: 'kb-1', name: '' }, { id: '', name: 'bad' }],
          is_end: false,
          next_cursor: 'p2',
        })
      }
      if (call.url.endsWith('get_addable_knowledge_base_list')) {
        return ok({ addable_knowledge_base_list: [{ id: 'kb-2', name: '第二库' }], is_end: true, next_cursor: 'ignored' })
      }
      if (call.url.endsWith('get_knowledge_base')) {
        return ok({
          infos: {
            'kb-1': { description: '一病区' },
            'kb-2': { description: '' },
            extra: 'skip',
          },
        })
      }
      return ok({ info_list: [] })
    })
    await expect(provider.list()).rejects.toBeInstanceOf(ImaKnowledgeBaseError)

    const good = install((call) => {
      if (call.url.endsWith('get_addable_knowledge_base_list') && call.body.cursor === '') {
        return ok({ addable_knowledge_base_list: [{ id: 'kb-1' }], is_end: false, next_cursor: 'p2' })
      }
      if (call.url.endsWith('get_addable_knowledge_base_list')) {
        return ok({ addable_knowledge_base_list: [{ id: 'kb-2', name: '第二库' }], is_end: true })
      }
      return ok({
        infos: {
          'kb-1': { description: '一病区' },
          'kb-2': { description: '' },
          extra: 'skip',
        },
      })
    })
    await expect(provider.list()).resolves.toEqual([
      { id: 'kb-1', name: 'kb-1', description: '一病区' },
      { id: 'kb-2', name: '第二库' },
    ])
    expect(good.some(call => call.url.endsWith('search_knowledge_base'))).toBe(false)
    expect(calls.length).toBeGreaterThan(0)
  })

  it('searches bases when none are addable and stops a stalled cursor', async () => {
    const provider = makeProvider()
    install((call) => {
      if (call.url.endsWith('get_addable_knowledge_base_list')) {
        return ok({ addable_knowledge_base_list: [], is_end: false })
      }
      if (call.url.endsWith('search_knowledge_base') && call.body.cursor === '') {
        return ok({ info_list: [{ id: 'kb-3', name: '搜索库' }], is_end: false, next_cursor: 'same' })
      }
      if (call.url.endsWith('get_knowledge_base')) return ok({ infos: {} })
      return ok({ info_list: [], is_end: false, next_cursor: 'same' })
    })
    await expect(provider.list()).resolves.toEqual([{ id: 'kb-3', name: '搜索库' }])
  })

  it('fails loud on a broken envelope', async () => {
    const provider = makeProvider()
    install(() => jsonResponse('not-json'))
    await expect(provider.list()).rejects.toThrow(/non-JSON/)

    install(() => jsonResponse(JSON.stringify({ msg: 'x' })))
    await expect(provider.list()).rejects.toThrow(/without a code/)

    install(() => jsonResponse(JSON.stringify({ code: 110030, msg: '' })))
    await expect(provider.list()).rejects.toThrow(/IMA code 110030/)

    install(() => jsonResponse(JSON.stringify({ code: 110030, msg: '无权限' })))
    await expect(provider.list()).rejects.toThrow(/无权限/)

    install(() => jsonResponse(JSON.stringify({ code: 0, data: [] })))
    await expect(provider.list()).rejects.toThrow(/not an object/)

    install(() => jsonResponse(JSON.stringify({ code: 0, data: null })))
    await expect(provider.list()).rejects.toThrow(/without addable_knowledge_base_list/)

    install(() => jsonResponse('nope', 401))
    await expect(provider.list()).rejects.toThrow(/HTTP 401/)

    install(() => { throw new Error('offline') })
    await expect(provider.list()).rejects.toThrow(/offline/)

    install(() => { throw 'down' })
    await expect(provider.list()).rejects.toThrow(/down/)

    install(() => ({ ok: true, status: 200, body: null }) as Response)
    await expect(provider.list()).rejects.toThrow(/non-JSON/)

    const providerSmall = makeProvider({ maxResponseBytes: 4 })
    install(() => ok({ addable_knowledge_base_list: [{ id: 'kb-1', name: 'too-big' }], is_end: true }))
    await expect(providerSmall.list()).rejects.toThrow(/exceeds the 4-byte limit/)

    install(() => ok({ addable_knowledge_base_list: [{ id: 'kb-1', name: '库' }], is_end: true }))
    install(call => call.url.endsWith('get_knowledge_base')
      ? ok({ infos: [] })
      : ok({ addable_knowledge_base_list: [{ id: 'kb-1', name: '库' }], is_end: true }))
    await expect(provider.list()).rejects.toThrow(/without an infos object/)
  })

  it('reads credentials from the configured directory when the seam is empty', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ima-kb-'))
    try {
      writeFileSync(join(dir, 'client_id'), '\uFEFFfile-client\n')
      writeFileSync(join(dir, 'api_key'), '  file-key  ')
      const calls = install(() => ok({ addable_knowledge_base_list: [], is_end: true, info_list: [] }))
      const provider = makeProvider({ credentialDir: dir }, { IMA_OPENAPI_CLIENTID: '', IMA_OPENAPI_APIKEY: '' })
      await provider.list()
      expect(calls[0]?.headers.get('ima-openapi-clientid')).toBe('file-client')
      expect(calls[0]?.headers.get('ima-openapi-apikey')).toBe('file-key')

      writeFileSync(join(dir, 'client_id'), '   ')
      const blank = makeProvider({ credentialDir: dir }, {})
      await expect(blank.list()).rejects.toThrow(/未配置 IMA 凭证/)

      const broken = join(dir, 'broken')
      mkdirSync(broken)
      mkdirSync(join(broken, 'client_id'))
      const unreadable = makeProvider({ credentialDir: broken }, {})
      await expect(unreadable.list()).rejects.toThrow(/cannot read IMA client_id/)

      const missing = makeProvider({ credentialDir: join(dir, 'missing-dir') }, {})
      await expect(missing.list()).rejects.toThrow(/未配置 IMA 凭证/)

      const original = io.readFileSync
      io.readFileSync = () => { throw 'boom' }
      try {
        const thrown = makeProvider({ credentialDir: dir }, {})
        await expect(thrown.list()).rejects.toThrow(/boom/)
      } finally {
        io.readFileSync = original
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('walks folders and searches documents', async () => {
    const provider = makeProvider()
    install((call) => {
      if (call.body.folder_id === 'folder-1') {
        return ok({
          knowledge_list: [
            { media_id: 'media-2', title: '' },
            { folder_id: 'folder-1' },
            1,
          ],
          is_end: true,
        })
      }
      return ok({
        knowledge_list: [
          { media_id: 'media-1', title: '查房记录' },
          { folder_id: 'folder-1' },
          { folder_id: 'folder-1' },
        ],
        is_end: false,
        next_cursor: '',
      })
    })
    await expect(provider.listDocuments(baseId)).rejects.toThrow(/not an object/)

    install((call) => {
      if (call.body.folder_id === 'folder-1') {
        return ok({
          knowledge_list: [{ media_id: 'media-2', title: '' }, { folder_id: 'folder-1' }],
          is_end: true,
        })
      }
      return ok({
        knowledge_list: [
          { media_id: 'media-1', title: '查房记录' },
          { folder_id: 'folder-1' },
          { folder_id: 'folder-1' },
        ],
        is_end: false,
      })
    })
    await expect(provider.listDocuments(baseId)).resolves.toEqual({
      documents: [
        { id: 'media-1', title: '查房记录' },
        { id: 'media-2', title: 'media-2' },
      ],
      total: 2,
    })

    install((call) => {
      if (!call.url.endsWith('search_knowledge')) return ok({})
      return ok({ info_list: [{ folder_id: 'folder-9' }] })
    })
    await expect(provider.listDocuments(baseId, { keyword: '查房' })).rejects.toThrow(/without a media_id/)

    install(() => ok({ info_list: [{ media_id: '', title: '空' }] }))
    await expect(provider.listDocuments(baseId, { keyword: '查房' })).rejects.toThrow(/without a media_id or folder_id/)

    const found = install((call) => {
      expect(call.body.query).toBe('查房')
      return ok({ info_list: [{ media_id: 'media-9', title: '命中' }], is_end: true })
    })
    await expect(provider.listDocuments(baseId, { keyword: '查房' })).resolves.toEqual({
      documents: [{ id: 'media-9', title: '命中' }],
      total: 1,
    })
    expect(found[0]?.url).toContain('search_knowledge')

    const many = Array.from({ length: 201 }, (_, index) => ({ media_id: `m-${index}`, title: `t-${index}` }))
    install(() => ok({ knowledge_list: many, is_end: true }))
    const capped = await provider.listDocuments(baseId)
    expect(capped.documents).toHaveLength(200)
    expect(capped.total).toBe(200)
  })

  it('stops a document walk at the page cap', async () => {
    const provider = makeProvider()
    let pages = 0
    install(() => {
      pages += 1
      return ok({
        knowledge_list: [{ media_id: `m-${pages}`, title: `t-${pages}` }],
        is_end: false,
        next_cursor: `c-${pages}`,
      })
    })
    const page = await provider.listDocuments(baseId)
    expect(pages).toBe(20)
    expect(page.documents).toHaveLength(20)
  })

  it('reads a note, and does not download other media', async () => {
    const provider = makeProvider()
    install((call) => {
      if (call.url.endsWith('get_doc_content')) return ok({})
      return ok({ media_type: 11, notebook_ext_info: { notebook_id: 'note-1' } })
    })
    await expect(provider.readDocument(mediaId)).rejects.toThrow(/without text/)

    install((call) => {
      if (call.url.endsWith('get_doc_content')) {
        expect(call.body).toEqual({ note_id: 'note-1', target_content_format: 0 })
        return ok({ content: '床旁所见' })
      }
      return ok({ media_type: 11, notebook_ext_info: { notebook_id: 'note-1' } })
    })
    await expect(provider.readDocument(mediaId)).resolves.toEqual({
      id: mediaId,
      title: mediaId,
      chunks: [{ index: 1, content: '床旁所见' }],
      total: 1,
      page: 1,
      pageSize: 1,
    })
    await expect(provider.readDocument(mediaId, { page: 2 })).resolves.toMatchObject({
      chunks: [],
      total: 1,
      page: 2,
    })

    install(call => call.url.endsWith('get_doc_content') ? ok({ content: '' }) : ok({
      media_type: 11,
      notebook_ext_info: { notebook_id: 'note-1' },
    }))
    await expect(provider.readDocument(mediaId)).resolves.toMatchObject({ chunks: [], total: 0 })
    await expect(provider.readDocument(mediaId, { page: 2 })).resolves.toMatchObject({ chunks: [], total: 0, page: 2 })

    install(() => ok({ media_type: 1, url_info: { url: 'https://cdn.example/a.pdf' } }))
    await expect(provider.readDocument(mediaId)).resolves.toMatchObject({
      sourceUrl: 'https://cdn.example/a.pdf',
      chunks: [{ index: 1, content: '请使用 IMA 客户端查看原文。' }],
    })

    install(() => ok({ media_type: 1, url_info: { url: 'javascript:alert(1)' } }))
    const scriptUrl = await provider.readDocument(mediaId)
    expect(scriptUrl.sourceUrl).toBeUndefined()

    install(() => ok({ media_type: 1, url_info: { url: 'not a url' } }))
    const badUrl = await provider.readDocument(mediaId)
    expect(badUrl.sourceUrl).toBeUndefined()

    install(() => ok({ media_type: 11, notebook_ext_info: { notebook_id: '' } }))
    await expect(provider.readDocument(mediaId)).resolves.toMatchObject({
      chunks: [{ content: '请使用 IMA 客户端查看原文。' }],
    })

    install(() => ok({ media_type: 2 }))
    const plain = await provider.readDocument(mediaId)
    expect(plain.sourceUrl).toBeUndefined()
    expect(plain.chunks[0]?.content).toBe('请使用 IMA 客户端查看原文。')
  })

  it('downloads Word, text, and HTML from an allowed host and ignores other hosts', async () => {
    const provider = makeProvider()
    const xml = '<w:document><w:p><w:r><w:t>床旁所见</w:t></w:r></w:p><w:p><w:t>&#x4e8c;&#50;&amp;&lt;&gt;&quot;&apos;</w:t></w:p></w:document>'
    const docx = zipEntry('word/document.xml', Buffer.from(xml), 8)
    const calls = install((call) => {
      if (call.url.startsWith('https://pkb.ima.myqcloud.com/')) {
        expect(call.headers.get('ima-openapi-apikey')).toBeNull()
        expect(call.headers.get('x-ima-sign')).toBe('sig')
        expect(call.headers.get('authorization')).toBeNull()
        return new Response(responseBody(docx))
      }
      return ok({
        media_type: 3,
        url_info: {
          url: 'https://pkb.ima.myqcloud.com/guide.docx',
          headers: { 'X-IMA-Sign': 'sig', Authorization: 'nope', 'not a header': 'x', '': 'y', Empty: '' },
        },
      })
    })
    await expect(provider.readDocument(mediaId)).resolves.toMatchObject({
      sourceUrl: 'https://pkb.ima.myqcloud.com/guide.docx',
      chunks: [{ content: '床旁所见\n二2&<>"\'' }],
    })
    expect(calls.some(call => call.url.startsWith('https://pkb.ima.myqcloud.com/'))).toBe(true)

    const stored = zipEntry('word/document.xml', Buffer.from('<w:t>stored</w:t>'), 0)
    install(call => call.url.includes('/openapi/') ? ok({
      media_type: 1,
      url_info: { url: 'https://files.ima.qq.com/a.docx' },
    }) : new Response(responseBody(stored)))
    await expect(provider.readDocument(mediaId)).resolves.toMatchObject({
      chunks: [{ content: 'stored' }],
    })

    install(call => call.url.includes('myqcloud.com')
      ? new Response(new TextEncoder().encode('  第一行  '))
      : ok({ media_type: 13, url_info: { url: 'https://pkb.ima.myqcloud.com/a.txt?token=1' } }))
    await expect(provider.readDocument(mediaId)).resolves.toMatchObject({ chunks: [{ content: '第一行' }] })

    install(call => call.url.includes('myqcloud.com')
      ? new Response(new TextEncoder().encode('<style>x</style><script>y</script><p>标题</p>'))
      : ok({ media_type: 20, url_info: { url: 'https://pkb.ima.myqcloud.com/a.html' } }))
    await expect(provider.readDocument(mediaId)).resolves.toMatchObject({ chunks: [{ content: '标题' }] })

    install(call => call.url.includes('myqcloud.com')
      ? new Response(new TextEncoder().encode('a'.repeat(100_001)))
      : ok({ media_type: 7, url_info: { url: 'https://pkb.ima.myqcloud.com/a.md' } }))
    const long = await provider.readDocument(mediaId)
    expect(long.chunks[0]?.content.endsWith('（正文过长，已截断）')).toBe(true)

    install(() => ok({ media_type: 3, url_info: { url: 'https://cdn.example/a.docx' } }))
    const foreign = await provider.readDocument(mediaId)
    expect(foreign.chunks[0]?.content).toBe('请使用 IMA 客户端查看原文。')

    install(call => call.url.includes('myqcloud.com') ? new Response('nope', { status: 500 }) : ok({
      media_type: 13,
      url_info: { url: 'https://user:pw@pkb.ima.myqcloud.com/a.txt' },
    }))
    const secretUrl = await provider.readDocument(mediaId)
    expect(secretUrl.chunks[0]?.content).toBe('请使用 IMA 客户端查看原文。')

    install(call => call.url.includes('myqcloud.com') ? new Response('nope', { status: 500 }) : ok({
      media_type: 13,
      url_info: { url: 'https://pkb.ima.myqcloud.com/a.txt' },
    }))
    const failed = await provider.readDocument(mediaId)
    expect(failed.chunks[0]?.content).toBe('请使用 IMA 客户端查看原文。')

    const small = makeProvider({ maxResponseBytes: 200 })
    install(call => call.url.includes('myqcloud.com') ? new Response(new Uint8Array(250)) : ok({
      media_type: 13,
      url_info: { url: 'https://pkb.ima.myqcloud.com/a.txt' },
    }))
    await expect(small.readDocument(mediaId)).rejects.toThrow(/exceeds the 200-byte limit/)

    install(call => call.url.includes('myqcloud.com')
      ? new Response(responseBody(zipEntry('word/other.xml', Buffer.from('x'), 0)))
      : ok({ media_type: 3, url_info: { url: 'https://pkb.ima.myqcloud.com/a.docx' } }))
    const missingXml = await provider.readDocument(mediaId)
    expect(missingXml.chunks[0]?.content).toBe('请使用 IMA 客户端查看原文。')

    const brokenName = Buffer.from('word/document.xml')
    const brokenLocal = Buffer.alloc(30)
    brokenLocal.writeUInt32LE(0x04034b50, 0)
    brokenLocal.writeUInt16LE(8, 8)
    brokenLocal.writeUInt32LE(3, 18)
    brokenLocal.writeUInt32LE(10, 22)
    brokenLocal.writeUInt16LE(brokenName.length, 26)
    const broken = Buffer.concat([brokenLocal, brokenName, Buffer.from([0, 1, 2])])
    install(call => call.url.includes('myqcloud.com') ? new Response(broken) : ok({
      media_type: 3,
      url_info: { url: 'https://pkb.ima.myqcloud.com/a.docx' },
    }))
    const corrupt = await provider.readDocument(mediaId)
    expect(corrupt.chunks[0]?.content).toBe('请使用 IMA 客户端查看原文。')

    const odd = Buffer.alloc(30)
    odd.writeUInt32LE(0x04034b50, 0)
    odd.writeUInt16LE(12, 8)
    odd.writeUInt32LE(1, 18)
    odd.writeUInt16LE(Buffer.byteLength('word/document.xml'), 26)
    install(call => call.url.includes('myqcloud.com')
      ? new Response(Buffer.concat([odd, Buffer.from('word/document.xml'), Buffer.from('x')]))
      : ok({ media_type: 3, url_info: { url: 'https://pkb.ima.myqcloud.com/a.docx' } }))
    const otherMethod = await provider.readDocument(mediaId)
    expect(otherMethod.chunks[0]?.content).toBe('请使用 IMA 客户端查看原文。')

    install((call) => {
      if (call.url.includes('myqcloud.com')) return Promise.reject(new Error('reset'))
      return ok({ media_type: 13, url_info: { url: 'https://pkb.ima.myqcloud.com/a.txt' } })
    })
    const reset = await provider.readDocument(mediaId)
    expect(reset.chunks[0]?.content).toBe('请使用 IMA 客户端查看原文。')

    install(call => call.url.includes('myqcloud.com')
      ? new Response(new TextEncoder().encode('# 标题'))
      : ok({ media_type: 2, url_info: { url: 'https://pkb.ima.myqcloud.com/a.markdown' } }))
    await expect(provider.readDocument(mediaId)).resolves.toMatchObject({ chunks: [{ content: '# 标题' }] })

    install(call => call.url.includes('/openapi/')
      ? ok({ media_type: 2, url_info: { url: 'https://ima.qq.com/a.htm' } })
      : new Response(new TextEncoder().encode('<p>页</p>')))
    await expect(provider.readDocument(mediaId)).resolves.toMatchObject({ chunks: [{ content: '页' }] })

    install(call => call.url.includes('myqcloud.com')
      ? new Response(new TextEncoder().encode('   '))
      : ok({ media_type: 13, url_info: { url: 'https://pkb.ima.myqcloud.com/blank.txt' } }))
    const blank = await provider.readDocument(mediaId)
    expect(blank.chunks[0]?.content).toBe('请使用 IMA 客户端查看原文。')

    install((call) => {
      if (!call.url.includes('myqcloud.com')) {
        return ok({ media_type: 13, url_info: { url: 'https://pkb.ima.myqcloud.com/a.txt' } })
      }
      const redirected = new Response(new TextEncoder().encode('secret'))
      Object.defineProperty(redirected, 'url', { value: 'https://evil.example/a.txt' })
      return redirected
    })
    const redirected = await provider.readDocument(mediaId)
    expect(redirected.chunks[0]?.content).toBe('请使用 IMA 客户端查看原文。')

    const emptyHeader = Buffer.alloc(30)
    emptyHeader.writeUInt32LE(0x04034b50, 0)
    install(call => call.url.includes('myqcloud.com') ? new Response(emptyHeader) : ok({
      media_type: 3,
      url_info: { url: 'https://pkb.ima.myqcloud.com/a.docx' },
    }))
    const zeroSize = await provider.readDocument(mediaId)
    expect(zeroSize.chunks[0]?.content).toBe('请使用 IMA 客户端查看原文。')

    install(call => call.url.includes('myqcloud.com') ? new Response(new Uint8Array(4)) : ok({
      media_type: 3,
      url_info: { url: 'https://pkb.ima.myqcloud.com/a.docx' },
    }))
    const tiny = await provider.readDocument(mediaId)
    expect(tiny.chunks[0]?.content).toBe('请使用 IMA 客户端查看原文。')

    install(() => ok({ media_type: 13, url_info: { url: 'http://pkb.ima.myqcloud.com/a.txt' } }))
    const insecure = await provider.readDocument(mediaId)
    expect(insecure.chunks[0]?.content).toBe('请使用 IMA 客户端查看原文。')

    install(call => call.url.includes('myqcloud.com') ? new Response(null) : ok({
      media_type: 13,
      url_info: { url: 'https://pkb.ima.myqcloud.com/a.txt' },
    }))
    const emptyBody = await provider.readDocument(mediaId)
    expect(emptyBody.chunks[0]?.content).toBe('请使用 IMA 客户端查看原文。')

    install(call => call.url.includes('myqcloud.com')
      ? new Response(new TextEncoder().encode('plain'))
      : ok({ media_type: '13', url_info: { url: 'https://pkb.ima.myqcloud.com/a.txt' } }))
    await expect(provider.readDocument(mediaId)).resolves.toMatchObject({ chunks: [{ content: 'plain' }] })

    install(call => call.url.includes('myqcloud.com')
      ? new Response(new TextEncoder().encode('%PDF'))
      : ok({ media_type: 1, url_info: { url: 'https://pkb.ima.myqcloud.com/a.pdf' } }))
    const pdf = await provider.readDocument(mediaId)
    expect(pdf.chunks[0]?.content).toBe('请使用 IMA 客户端查看原文。')

    const overName = Buffer.from('word/document.xml')
    const overLocal = Buffer.alloc(30)
    overLocal.writeUInt32LE(0x04034b50, 0)
    overLocal.writeUInt16LE(0, 8)
    overLocal.writeUInt32LE(50, 18)
    overLocal.writeUInt16LE(overName.length, 26)
    install(call => call.url.includes('myqcloud.com')
      ? new Response(Buffer.concat([overLocal, overName, Buffer.from('x')]))
      : ok({ media_type: 3, url_info: { url: 'https://pkb.ima.myqcloud.com/a.docx' } }))
    const oversize = await provider.readDocument(mediaId)
    expect(oversize.chunks[0]?.content).toBe('请使用 IMA 客户端查看原文。')

    install((call) => {
      if (call.url.includes('myqcloud.com')) return Promise.reject('reset')
      return ok({ media_type: 13, url_info: { url: 'https://pkb.ima.myqcloud.com/a.txt' } })
    })
    const textReset = await provider.readDocument(mediaId)
    expect(textReset.chunks[0]?.content).toBe('请使用 IMA 客户端查看原文。')
  })

  it('embeds Word pictures as data URLs and keeps them when the text is capped', async () => {
    const provider = makeProvider()
    const png = Buffer.from('png-bytes')
    const jpg = Buffer.from('jpg-bytes')
    const pngUrl = `data:image/png;base64,${png.toString('base64')}`
    const drawing = '<w:drawing><a:blip r:embed="rIdPng"/></w:drawing>'
    const xml = '<w:document><w:p><w:t>说明</w:t></w:p>'
      + '<mc:Fallback><w:drawing><a:blip r:embed="rIdJpg"/></w:drawing></mc:Fallback>'
      + '<w:pict><v:imagedata r:id="rIdPng"/></w:pict>'
      + '<w:drawing><a:blip/></w:drawing>'
      + '<w:drawing><a:blip r:embed="rIdMissing"/></w:drawing>'
      + drawing.repeat(32)
      + '</w:document>'
    const rels = '<Relationships>'
      + '<Relationship Id="rIdPng" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/./image1.png"/>'
      + '<Relationship Id="rIdJpg" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="word/media/photo.jpg"/>'
      + '<Relationship Id="rIdJpeg" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/missing.jpeg"/>'
      + '<Relationship Id="rIdGif" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="/media//anim.gif"/>'
      + '<Relationship Id="rIdWebp" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/still.webp"/>'
      + '<Relationship Id="rIdEmf" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media\\clip.emf"/>'
      + '<Relationship Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/no-id.png"/>'
      + '<Relationship Id="rIdNoType" Target="media/no-type.png"/>'
      + '<Relationship Id="rIdNoTarget" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image"/>'
      + '<Relationship Id="rIdLink" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.com"/>'
      + '</Relationships>'
    const docx = Buffer.concat([
      zipEntry('word/document.xml', Buffer.from(xml), 8),
      zipEntry('word/_rels/document.xml.rels', Buffer.from(rels), 0),
      zipEntry('word/media/image1.png', png, 0),
      zipEntry('word/media/photo.jpg', jpg, 0),
      zipEntry('word/media/anim.gif', Buffer.from('gif'), 0),
    ])
    const read = (body: Uint8Array) => {
      install(call => call.url.includes('myqcloud.com') ? new Response(responseBody(body)) : ok({
        media_type: 3,
        url_info: { url: 'https://pkb.ima.myqcloud.com/guide.docx' },
      }))
    }
    read(docx)
    const shown = await provider.readDocument(mediaId)
    const content = shown.chunks[0]?.content ?? ''
    expect(content).toContain('说明')
    expect(content.split(`[[dsh-image:${pngUrl}]]`).length - 1).toBe(32)
    expect(content).not.toContain(jpg.toString('base64'))

    const longXml = `<w:document><w:p><w:t>${'a'.repeat(100_001)}</w:t></w:p>${drawing}</w:document>`
    const longRels = '<Relationships><Relationship Id="rIdPng" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image1.png"/></Relationships>'
    read(Buffer.concat([
      zipEntry('word/document.xml', Buffer.from(longXml), 0),
      zipEntry('word/_rels/document.xml.rels', Buffer.from(longRels), 0),
      zipEntry('word/media/image1.png', png, 8),
    ]))
    const capped = await provider.readDocument(mediaId)
    expect(capped.chunks[0]?.content).toContain(`[[dsh-image:${pngUrl}]]`)
    expect(capped.chunks[0]?.content.endsWith('（正文过长，已截断）')).toBe(true)

    const plain = Buffer.concat([
      zipEntry('word/document.xml', Buffer.from('<w:t>纯文本</w:t>'), 0),
      zipEntry('word/_rels/document.xml.rels', Buffer.from('<Relationships></Relationships>'), 0),
    ])
    read(plain)
    await expect(provider.readDocument(mediaId)).resolves.toMatchObject({
      chunks: [{ content: '纯文本' }],
    })
  })

  it('uploads a file through COS without sending the OpenAPI key', async () => {
    const provider = makeProvider()
    install((call) => {
      if (call.url.endsWith('check_repeated_names')) {
        return ok({ results: [{ name: 'note.txt', is_repeated: false }, { name: 'other.txt' }] })
      }
      if (call.url.endsWith('create_media')) {
        expect(call.body).toMatchObject({
          file_name: 'note.txt',
          file_ext: 'txt',
          content_type: 'text/plain',
          knowledge_base_id: baseId,
          file_size: 5,
        })
        return ok({
          media_id: 'media-new',
          cos_credential: {
            token: 'token-1',
            secret_id: 'sid',
            secret_key: 'skey',
            bucket_name: 'bucket-1',
            region: 'ap-guangzhou',
            cos_key: 'path/note.txt',
            start_time: 10,
            expired_time: '20',
          },
        })
      }
      if (call.url.startsWith('https://bucket-1.cos.ap-guangzhou.myqcloud.com/')) {
        expect(call.headers.get('ima-openapi-apikey')).toBeNull()
        expect(call.headers.get('x-cos-security-token')).toBe('token-1')
        expect(call.headers.get('authorization')).toContain('q-signature=')
        expect(call.headers.get('authorization')).not.toContain('skey')
        return new Response(null, { status: 200 })
      }
      if (call.url.endsWith('add_knowledge')) {
        expect(call.body).toMatchObject({
          media_type: 13,
          media_id: 'media-new',
          title: 'note.txt',
          file_info: { cos_key: 'path/note.txt', file_name: 'note.txt', file_size: 5 },
        })
        return ok({ media_id: 'media-new' })
      }
      throw new Error(call.url)
    })
    await expect(provider.uploadDocument(baseId, {
      fileName: 'C:\\docs\\note.txt',
      dataBase64: Buffer.from('hello').toString('base64'),
    })).resolves.toEqual({ id: 'media-new' })

    install(call => call.url.endsWith('check_repeated_names')
      ? ok({ results: [{ name: 'note.txt', is_repeated: true }] })
      : ok({}))
    await expect(provider.uploadDocument(baseId, {
      fileName: 'note.txt',
      dataBase64: Buffer.from('hello').toString('base64'),
    })).rejects.toThrow(/同名文件/)

    await expect(provider.uploadDocument(baseId, { fileName: 'note.exe', dataBase64: 'YQ==' })).rejects.toThrow(/不支持/)
    await expect(provider.uploadDocument(baseId, { fileName: 'readme', dataBase64: 'YQ==' })).rejects.toThrow(/不支持/)
    await expect(provider.uploadDocument(baseId, { fileName: '..', dataBase64: 'YQ==' })).rejects.toThrow(/文件名无效/)
    await expect(provider.uploadDocument(baseId, { fileName: 'note.txt', dataBase64: '***' })).rejects.toThrow(/不是有效/)
    await expect(provider.uploadDocument(baseId, { fileName: 'note.txt', dataBase64: '' })).rejects.toThrow(/不是有效/)

    const huge = Buffer.alloc(64).toString('base64')
    await expect(makeProvider({ maxResponseBytes: 8 }).uploadDocument(baseId, {
      fileName: 'note.txt',
      dataBase64: huge,
    })).rejects.toThrow(/无法上传/)

    install(() => ok({ results: 'nope' }))
    await expect(provider.uploadDocument(baseId, {
      fileName: 'note.txt',
      dataBase64: Buffer.from('hello').toString('base64'),
    })).rejects.toThrow()

    install(call => call.url.endsWith('create_media') ? ok({}) : ok({ results: [] }))
    await expect(provider.uploadDocument(baseId, {
      fileName: 'note.txt',
      dataBase64: Buffer.from('hello').toString('base64'),
    })).rejects.toThrow(/no upload credential/)

    install((call) => {
      if (call.url.endsWith('create_media')) {
        return ok({
          media_id: 'media-new',
          cos_credential: { token: 't', secret_id: 'sid', secret_key: 'skey', bucket_name: 'bad host', region: 'ap-guangzhou', cos_key: 'a' },
        })
      }
      return ok({ results: [] })
    })
    await expect(provider.uploadDocument(baseId, {
      fileName: 'note.txt',
      dataBase64: Buffer.from('hello').toString('base64'),
    })).rejects.toThrow(/invalid upload location/)

    install((call) => {
      if (call.url.endsWith('create_media')) {
        return ok({
          media_id: 'media-new',
          cos_credential: {
            token: 't', secret_id: 'sid', secret_key: 'skey',
            bucket_name: 'bucket-1', region: 'ap-guangzhou', cos_key: '../secret',
          },
        })
      }
      return ok({ results: [] })
    })
    await expect(provider.uploadDocument(baseId, {
      fileName: 'note.txt',
      dataBase64: Buffer.from('hello').toString('base64'),
    })).rejects.toThrow(/invalid object key/)

    install((call) => {
      if (call.url.includes('.cos.')) return new Response('denied', { status: 403 })
      if (call.url.endsWith('create_media')) {
        return ok({
          media_id: 'media-new',
          cos_credential: {
            token: 't', secret_id: 'sid', secret_key: 'skey',
            bucket_name: 'bucket-1', region: 'ap-guangzhou', cos_key: 'a.txt',
            start_time: Number.NaN,
          },
        })
      }
      return ok({ results: [] })
    })
    await expect(provider.uploadDocument(baseId, {
      fileName: 'note.txt',
      dataBase64: Buffer.from('hello').toString('base64'),
    })).rejects.toThrow(/HTTP 403/)

    install((call) => {
      if (call.url.includes('.cos.')) return Promise.reject(new Error('reset'))
      if (call.url.endsWith('create_media')) {
        return ok({
          media_id: 'media-new',
          cos_credential: {
            token: 't', secret_id: 'sid', secret_key: 'skey',
            bucket_name: 'bucket-1', region: 'ap-guangzhou', cos_key: 'a.txt',
          },
        })
      }
      return ok({ results: [] })
    })
    await expect(provider.uploadDocument(baseId, {
      fileName: 'note.txt',
      dataBase64: Buffer.from('hello').toString('base64'),
    })).rejects.toThrow(/COS upload failed: reset/)

    install((call) => {
      if (call.url.includes('.cos.')) return Promise.reject('down')
      if (call.url.endsWith('create_media')) {
        return ok({
          media_id: 'media-new',
          cos_credential: {
            token: 't', secret_id: 'sid', secret_key: 'skey',
            bucket_name: 'bucket-1', region: 'ap-guangzhou', cos_key: 'a.txt',
          },
        })
      }
      return ok({ results: [] })
    })
    await expect(provider.uploadDocument(baseId, {
      fileName: 'note.txt',
      dataBase64: Buffer.from('hello').toString('base64'),
    })).rejects.toThrow(/COS upload failed: down/)

    install((call) => {
      if (call.url.includes('.cos.')) return Promise.reject(new Error('reset'))
      if (call.url.endsWith('create_media')) {
        return ok({
          media_id: 'media-new',
          cos_credential: {
            token: '', secret_id: 'sid', secret_key: 'skey',
            bucket_name: 'bucket-1', region: 'ap-guangzhou', cos_key: 'a.txt',
          },
        })
      }
      return ok({ results: [] })
    })
    await expect(provider.uploadDocument(baseId, {
      fileName: 'note.txt',
      dataBase64: Buffer.from('hello').toString('base64'),
    })).rejects.toThrow(/incomplete upload credential/)
  })

  it('creates a personal knowledge base', async () => {
    const provider = makeProvider()
    await expect(provider.create({ name: '  ' })).rejects.toThrow(/1 到 25/)
    await expect(provider.create({ name: '名'.repeat(26) })).rejects.toThrow(/1 到 25/)
    await expect(provider.create({ name: '新库', description: '介'.repeat(151) })).rejects.toThrow(/150/)

    const calls = install((call) => {
      expect(call.body).toEqual({ name: '新库', type: 1001, description: '说明' })
      return ok({ id: 'kb-new', name: '新库' })
    })
    await expect(provider.create({ name: ' 新库 ', description: ' 说明 ' })).resolves.toEqual({
      id: 'kb-new', name: '新库', description: '说明',
    })
    expect(calls[0]?.url).toContain('create_knowledge_base')

    install(() => ok({ knowledge_base_id: 'kb-alt' }))
    await expect(provider.create({ name: '另一个' })).resolves.toEqual({ id: 'kb-alt', name: '另一个' })

    install(() => ok({}))
    await expect(provider.create({ name: '空' })).rejects.toThrow(/no id/)
  })

  it('registers search_knowledge and returns excerpts from that base only', async () => {
    type SearchTool = {
      name: string
      execute: (args: unknown, exec: unknown) => Promise<{ documents: { id: string; title: string; excerpt: string }[] }>
    }
    let registered: SearchTool | undefined
    const ctx = new Context()
    new MapCredentials(ctx, {
      IMA_OPENAPI_CLIENTID: 'client-1',
      IMA_OPENAPI_APIKEY: 'key-1',
    })
    ctx.provide('tools', {
      register(definition: SearchTool) {
        if (definition.name === 'search_knowledge') registered = definition
        return () => {}
      },
    } as never)
    new ImaKnowledgeBase(ctx, {})
    await vi.waitFor(() => {
      expect(registered?.name).toBe('search_knowledge')
    })
    const tool = registered
    if (tool === undefined) throw new Error('tool was not registered')
    await expect(tool.execute({ baseId: '', query: 'x' }, {})).rejects.toThrow(/required/)
    await expect(tool.execute({ baseId: 'kb', query: '   ' }, {})).rejects.toThrow(/required/)

    install((call) => {
      if (call.url.endsWith('search_knowledge')) {
        expect(call.body.knowledge_base_id).toBe('kb-9')
        expect(call.body.query).toBe('指南')
        return ok({ info_list: [], is_end: true })
      }
      throw new Error('unexpected call')
    })
    await expect(tool.execute({ baseId: 'kb-9', query: '指南' }, {})).resolves.toEqual({ documents: [] })

    install((call) => {
      if (call.url.endsWith('search_knowledge')) {
        return ok({ info_list: [{ media_id: 'media-9', title: '命中' }], is_end: true })
      }
      if (call.url.endsWith('get_media_info')) {
        return ok({ media_type: 13, url_info: { url: 'https://pkb.ima.myqcloud.com/a.txt' } })
      }
      return new Response(new TextEncoder().encode('说明\n[[dsh-image:data:image/png;base64,aaaa]]\n结尾'))
    })
    const found = await tool.execute({ baseId: 'kb-9', query: '指南' }, {})
    expect(found.documents).toEqual([{ id: 'media-9', title: '命中', excerpt: '说明\n\n结尾' }])
    expect(found.documents[0]?.excerpt.includes('dsh-image')).toBe(false)
  })

  it('registers import_knowledge and uploads the named file into that base', async () => {
    type ImportTool = {
      name: string
      execute: (args: { baseId: string; path: string }) => Promise<{ id: string; fileName: string }>
    }
    let registered: ImportTool | undefined
    const ctx = new Context()
    new MapCredentials(ctx, {
      IMA_OPENAPI_CLIENTID: 'client-1',
      IMA_OPENAPI_APIKEY: 'key-1',
    })
    ctx.provide('tools', {
      register(definition: ImportTool) {
        if (definition.name === 'import_knowledge') registered = definition
        return () => {}
      },
    } as never)
    new ImaKnowledgeBase(ctx, {})
    await vi.waitFor(() => {
      expect(registered?.name).toBe('import_knowledge')
    })
    const tool = registered
    if (tool === undefined) throw new Error('tool was not registered')
    await expect(tool.execute({ baseId: '', path: 'note.txt' })).rejects.toThrow(/required/)
    await expect(tool.execute({ baseId: 'kb', path: '   ' })).rejects.toThrow(/required/)

    const dir = mkdtempSync(join(tmpdir(), 'kb-import-'))
    try {
      await expect(tool.execute({ baseId: 'kb', path: dir })).rejects.toThrow(/not a file/)
      await expect(tool.execute({ baseId: 'kb', path: join(dir, 'missing.txt') })).rejects.toThrow(/does not exist/)
      const rejected = join(dir, 'notes.jsonl')
      writeFileSync(rejected, '{}')
      await expect(tool.execute({ baseId: 'kb', path: rejected })).rejects.toThrow(/不支持/)

      const file = join(dir, 'note.txt')
      writeFileSync(file, 'hello')
      install((call) => {
        if (call.url.endsWith('check_repeated_names')) {
          expect(call.body.knowledge_base_id).toBe('kb-9')
          return ok({ results: [] })
        }
        if (call.url.endsWith('create_media')) {
          return ok({
            media_id: 'media-new',
            cos_credential: {
              token: 'token-1',
              secret_id: 'sid',
              secret_key: 'skey',
              bucket_name: 'bucket-1',
              region: 'ap-guangzhou',
              cos_key: 'path/note.txt',
              start_time: 10,
              expired_time: '20',
            },
          })
        }
        if (call.url.startsWith('https://bucket-1.cos.ap-guangzhou.myqcloud.com/')) {
          return new Response(null, { status: 200 })
        }
        if (call.url.endsWith('add_knowledge')) {
          expect(call.body).toMatchObject({ knowledge_base_id: 'kb-9', title: 'note.txt' })
          return ok({ media_id: 'media-new' })
        }
        throw new Error(call.url)
      })
      await expect(tool.execute({ baseId: 'kb-9', path: file })).resolves.toEqual({
        id: 'media-new',
        fileName: 'note.txt',
      })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('registers rename_knowledge and updates that base name', async () => {
    let registered: { name: string; execute: (args: { baseId: string; name: string }) => Promise<{ id: string; name: string }> } | undefined
    const ctx = new Context()
    new MapCredentials(ctx, {
      IMA_OPENAPI_CLIENTID: 'client-1',
      IMA_OPENAPI_APIKEY: 'key-1',
    })
    ctx.provide('tools', {
      register(definition: { name: string; execute: (args: { baseId: string; name: string }) => Promise<{ id: string; name: string }> }) {
        if (definition.name === 'rename_knowledge') registered = definition
        return () => {}
      },
    } as never)
    const provider = new ImaKnowledgeBase(ctx, {})
    await vi.waitFor(() => {
      expect(registered?.name).toBe('rename_knowledge')
    })
    const tool = registered
    if (tool === undefined) throw new Error('tool was not registered')
    await expect(tool.execute({ baseId: '', name: '新名称' })).rejects.toThrow(/required/)
    await expect(tool.execute({ baseId: 'kb', name: '   ' })).rejects.toThrow(/required/)
    await expect(provider.rename({ id: 'kb' as KnowledgeBaseId, name: '名'.repeat(26) })).rejects.toThrow(/1 到 25/)

    install((call) => {
      expect(call.url).toContain('update_knowledge_base_basic_info')
      expect(call.body).toEqual({
        update_fields: [1],
        id: 'kb-9',
        name: '新名称',
        current_name: '旧名称',
      })
      return ok({})
    })
    await expect(provider.rename({
      id: 'kb-9' as KnowledgeBaseId,
      name: ' 新名称 ',
      currentName: ' 旧名称 ',
    })).resolves.toEqual({ id: 'kb-9', name: '新名称' })
    install((call) => {
      expect(call.body).toEqual({ update_fields: [1], id: 'kb-9', name: '新名称' })
      return ok({})
    })
    await expect(tool.execute({ baseId: 'kb-9', name: ' 新名称 ' })).resolves.toEqual({ id: 'kb-9', name: '新名称' })
  })

  it('registers delete_knowledge and deletes only after the user confirms', async () => {
    type DeleteTool = {
      name: string
      execute: (
        args: { baseId: string; name: string },
        exec: { signal?: AbortSignal; agent?: unknown },
      ) => Promise<{ deleted: boolean; id: string; name: string }>
    }
    let registered: DeleteTool | undefined
    let selected: readonly string[] = ['取消']
    let answeredId = 'delete-knowledge'
    const asked: unknown[] = []
    const ctx = new Context()
    new MapCredentials(ctx, {
      IMA_OPENAPI_CLIENTID: 'client-1',
      IMA_OPENAPI_APIKEY: 'key-1',
    })
    ctx.provide('tools', {
      register(definition: DeleteTool) {
        if (definition.name === 'delete_knowledge') registered = definition
        return () => {}
      },
    } as never)
    ctx.provide('userQuestions', {
      ask: async (request: unknown) => {
        asked.push(request)
        return { answers: [{ id: answeredId, selected }] }
      },
    } as never)
    const provider = new ImaKnowledgeBase(ctx, {})
    await vi.waitFor(() => {
      expect(registered?.name).toBe('delete_knowledge')
    })
    const tool = registered
    if (tool === undefined) throw new Error('tool was not registered')
    await expect(tool.execute({ baseId: '', name: '旧库' }, {})).rejects.toThrow(/required/)
    await expect(tool.execute({ baseId: 'kb', name: '   ' }, {})).rejects.toThrow(/required/)

    await expect(tool.execute({ baseId: 'kb-9', name: ' 旧库 ' }, {})).resolves.toEqual({
      deleted: false,
      id: 'kb-9',
      name: '旧库',
    })
    expect(asked).toHaveLength(1)

    // An answer missing the question, or one that names another option, keeps the base.
    answeredId = 'other-question'
    await expect(tool.execute({ baseId: 'kb-9', name: '旧库' }, { signal: AbortSignal.timeout(1000), agent: {} })).resolves.toEqual({
      deleted: false,
      id: 'kb-9',
      name: '旧库',
    })

    answeredId = 'delete-knowledge'
    selected = ['删除']
    install((call) => {
      expect(call.url).toContain('delete_knowledge_base')
      expect(call.body).toEqual({ id: 'kb-9', current_name: '旧库' })
      return ok({})
    })
    await expect(tool.execute({ baseId: 'kb-9', name: '旧库' }, { signal: AbortSignal.timeout(1000), agent: {} })).resolves.toEqual({
      deleted: true,
      id: 'kb-9',
      name: '旧库',
    })
    install((call) => {
      expect(call.body).toEqual({ id: 'kb-9' })
      return ok({})
    })
    await expect(provider.delete({ id: 'kb-9' as KnowledgeBaseId })).resolves.toEqual({ id: 'kb-9' })
    await expect(provider.delete({ id: '' as KnowledgeBaseId })).rejects.toThrow(/不能为空/)

    // Losing the question service makes the tool refuse before asking.
    await ctx.fiber.dispose()
    await expect(tool.execute({ baseId: 'kb-9', name: '旧库' }, {})).rejects.toThrow(/confirmation/)
  })

})
