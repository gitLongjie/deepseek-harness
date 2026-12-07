/**
 * IMA Service Provider for the knowledge-base capability. Lists the knowledge
 * bases and documents a Tencent IMA account exposes through
 * `POST https://ima.qq.com/openapi/wiki/v1`, and reads note text through
 * `POST /openapi/note/v1/get_doc_content`. Word, including its embedded
 * images, plus text, Markdown, and HTML originals are downloaded from an
 * https URL on `ima.qq.com` or `myqcloud.com`. Credentials resolve per
 * operation: the credential seam
 * first (`IMA_OPENAPI_CLIENTID` / `IMA_OPENAPI_APIKEY`), then
 * `~/.config/ima/client_id` and `api_key`. Those headers go only to the
 * configured IMA host. File upload uses `create_media`, a COS PUT, and
 * `add_knowledge`; the COS request does not receive the OpenAPI key.
 * @module @deepseek-ai/dsh-kb-ima
 */

import { createHash, createHmac } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { inflateRawSync } from 'node:zlib'
import { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { KnowledgeBase } from '@deepseek-ai/dsh-kb'
import type {
  KnowledgeBaseId,
  KnowledgeBaseView,
  KnowledgeDocumentContent,
  KnowledgeDocumentId,
  KnowledgeDocumentPage,
  KnowledgeDocumentView,
} from '@deepseek-ai/dsh-kb'
import type { CredentialProvider, CredentialRef } from '@deepseek-ai/dsh-credentials'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import { launchEnvironmentOf } from '@deepseek-ai/dsh-launch-environment'
import { defineTool } from '@deepseek-ai/dsh-tools'

/** Public IMA host. An on-prem base URL replaces it through config or `$IMA_OPENAPI_BASE_URL`. */
const DEFAULT_BASE_URL = 'https://ima.qq.com'

const WIKI_PATH = '/openapi/wiki/v1'
const NOTE_PATH = '/openapi/note/v1'

/** IMA knowledge-base type for a personal base only the owner can see. */
const PERSONAL_BASE_TYPE = 1001

/** IMA's hard cap for `get_knowledge_list` and `get_addable_knowledge_base_list`. */
const LIST_LIMIT = 50

/** IMA's hard cap for `search_knowledge_base`. */
const SEARCH_BASE_LIMIT = 20

/** `get_knowledge_base` accepts at most 20 ids. */
const INFO_BATCH = 20

/** Bound on paged calls inside one sidebar read. */
const MAX_PAGES = 20

/** Bound on documents returned from one base, including nested folders. */
const MAX_DOCUMENTS = 200

/** Note media. Its body comes from the note API, not from `url_info`. */
const NOTE_MEDIA_TYPE = 11

/** Word media. Its body is `word/document.xml` inside the downloaded docx. */
const WORD_MEDIA_TYPE = 3

/** Plain-text media: Markdown and TXT. */
const TEXT_MEDIA_TYPES = new Set([7, 13])

/** HTML file media. */
const HTML_MEDIA_TYPE = 20

/** Characters of extracted text returned in one read. Image markers are not counted. */
const MAX_TEXT_CHARS = 100_000

/** Embedded pictures kept from one Word file. Later pictures are omitted. */
const MAX_EMBEDDED_IMAGES = 32

/** File kinds the upload path accepts. The extension selects the IMA media type. */
const UPLOAD_TYPES: Readonly<Record<string, { mediaType: number; contentType: string }>> = {
  pdf: { mediaType: 1, contentType: 'application/pdf' },
  doc: { mediaType: WORD_MEDIA_TYPE, contentType: 'application/msword' },
  docx: { mediaType: WORD_MEDIA_TYPE, contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' },
  ppt: { mediaType: 4, contentType: 'application/vnd.ms-powerpoint' },
  pptx: { mediaType: 4, contentType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' },
  xls: { mediaType: 5, contentType: 'application/vnd.ms-excel' },
  xlsx: { mediaType: 5, contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' },
  csv: { mediaType: 5, contentType: 'text/csv' },
  md: { mediaType: 7, contentType: 'text/markdown' },
  markdown: { mediaType: 7, contentType: 'text/markdown' },
  png: { mediaType: 9, contentType: 'image/png' },
  jpg: { mediaType: 9, contentType: 'image/jpeg' },
  jpeg: { mediaType: 9, contentType: 'image/jpeg' },
  webp: { mediaType: 9, contentType: 'image/webp' },
  txt: { mediaType: 13, contentType: 'text/plain' },
  html: { mediaType: HTML_MEDIA_TYPE, contentType: 'text/html' },
  htm: { mediaType: HTML_MEDIA_TYPE, contentType: 'text/html' },
  epub: { mediaType: 21, contentType: 'application/epub+zip' },
}

/** Plugin config. Absent connection fields resolve through the environment, then the public IMA host. */
export interface Config {
  /**
   * IMA API origin, for example `https://ima.qq.com`.
   * Falls back to `$IMA_OPENAPI_BASE_URL`, then the public host.
   */
  baseUrl?: string
  /**
   * Credential reference for the OpenAPI client id.
   * Falls back to `$IMA_OPENAPI_CLIENTID_ENV`, then `IMA_OPENAPI_CLIENTID`.
   */
  clientIdEnv?: string
  /**
   * Credential reference for the OpenAPI key.
   * Falls back to `$IMA_OPENAPI_APIKEY_ENV`, then `IMA_OPENAPI_APIKEY`.
   */
  apiKeyEnv?: string
  /**
   * Directory holding `client_id` and `api_key` when the credential seam has
   * no value. Defaults to `~/.config/ima`.
   */
  credentialDir?: string
  /** Per-request wall-time bound (ms, default 15,000). */
  requestTimeoutMs?: number
  /** Maximum accepted response body size (bytes, default 8 MiB). */
  maxResponseBytes?: number
  /**
   * External console for the manage action. Falls back to `$IMA_OPENAPI_WEB_UI_URL`.
   * Absent means no manage link: the page reads bases through the OpenAPI.
   */
  webUiUrl?: string
}

/** Fields schemastery fills. Connection fields stay optional until the provider resolves them. */
type ResolvedConfig = Required<Pick<Config, 'requestTimeoutMs' | 'maxResponseBytes'>> & Omit<Config, 'requestTimeoutMs' | 'maxResponseBytes'>

/** One IMA call rejected by transport or by a non-zero business code. The message never carries a credential. */
export class ImaKnowledgeBaseError extends Error {
  /** HTTP status of the failed response, when one arrived. */
  readonly status: number | undefined

  /**
   * @param message - the failure, safe to show in the sidebar retry state.
   * @param status - HTTP status, when the response arrived.
   */
  constructor(message: string, status?: number) {
    super(message)
    this.name = 'ImaKnowledgeBaseError'
    this.status = status
  }
}

/**
 * Reject a configured URL that is not an http(s) origin this client may call.
 * @param name - the config field, for the error.
 * @param raw - the candidate URL.
 */
function assertHttpUrl(name: string, raw: string): void {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new Error(`kb-ima: ${name} is not a valid URL: ${JSON.stringify(raw)}`)
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`kb-ima: ${name} must be an http(s) URL: ${JSON.stringify(raw)}`)
  }
}

/** @param value - an untrusted JSON value. @returns whether it is a non-array object. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Read one credential file. A missing or blank file is unconfigured.
 * @param dir - the credential directory.
 * @param name - `client_id` or `api_key`.
 * @returns the trimmed value, or undefined when the file is absent or blank.
 */
function readCredentialFile(dir: string, name: string): string | undefined {
  let text: string
  try {
    text = readFileSync(join(dir, name), 'utf8')
  } catch (error) {
    const code = isRecord(error) ? error.code : undefined
    if (code === 'ENOENT') return undefined
    const detail = error instanceof Error ? error.message : String(error)
    throw new ImaKnowledgeBaseError(`cannot read IMA ${name}: ${detail}`)
  }
  const value = text.replace(/^\uFEFF/, '').trim()
  return value === '' ? undefined : value
}

/** The question service delete_knowledge uses before it removes a base. */
interface DeleteConfirmation {
  ask(request: {
    questions: readonly [{
      id: string
      question: string
      detail: string
      header: string
      options: readonly { label: string; description: string }[]
      intent: { kind: 'approval'; approve: string; reject: string }
    }]
    agent?: unknown
    signal?: AbortSignal
  }): Promise<{ answers: readonly { id: string; selected: readonly string[] }[] }>
}

/**
 * The IMA knowledge-base implementation. The sidebar keeps calling
 * `list` / `create` / `listDocuments` / `readDocument` / `uploadDocument`; this
 * provider speaks IMA's OpenAPI underneath. A base or document without an
 * id is a contract failure, not a silently emptied page.
 */
export default class ImaKnowledgeBase extends KnowledgeBase {
  static inject = ['credentials']

  static Config: z<Config> = z.object({
    baseUrl: z.string(),
    clientIdEnv: z.string().role('credential-ref'),
    apiKeyEnv: z.string().role('credential-ref'),
    credentialDir: z.string(),
    requestTimeoutMs: z.number().step(1).min(1).default(15_000),
    maxResponseBytes: z.number().step(1).min(1).default(8 * 1024 * 1024),
    webUiUrl: z.string(),
  })

  private readonly baseUrl: string
  private readonly clientIdEnv: CredentialRef
  private readonly apiKeyEnv: CredentialRef
  private readonly credentialDir: string
  private readonly webUiUrl: string | null
  private readonly timeoutMs: number
  private readonly maxResponseBytes: number
  private readonly credentials: CredentialProvider
  private deleteConfirmation: DeleteConfirmation | undefined

  /**
   * @param ctx - host context. `credentials` is required.
   * @param config - plugin config. Absent connection fields resolve here.
   */
  constructor(ctx: Context, config: Config) {
    super(ctx)
    const resolved = ImaKnowledgeBase.Config(config) as ResolvedConfig
    const env = launchEnvironmentOf(ctx)
    const envValue = (name: string): string | undefined => {
      const hit = env.get(name)
      return hit !== undefined && hit.value !== '' ? hit.value : undefined
    }
    const baseUrl = resolved.baseUrl ?? envValue('IMA_OPENAPI_BASE_URL') ?? DEFAULT_BASE_URL
    assertHttpUrl('baseUrl', baseUrl)
    const webUiUrl = resolved.webUiUrl !== undefined && resolved.webUiUrl !== ''
      ? resolved.webUiUrl
      : envValue('IMA_OPENAPI_WEB_UI_URL')
    if (webUiUrl !== undefined) assertHttpUrl('webUiUrl', webUiUrl)
    this.baseUrl = baseUrl.replace(/\/+$/, '')
    this.webUiUrl = webUiUrl ?? null
    const clientIdEnv = resolved.clientIdEnv !== undefined && resolved.clientIdEnv !== ''
      ? resolved.clientIdEnv
      : (envValue('IMA_OPENAPI_CLIENTID_ENV') ?? 'IMA_OPENAPI_CLIENTID')
    const apiKeyEnv = resolved.apiKeyEnv !== undefined && resolved.apiKeyEnv !== ''
      ? resolved.apiKeyEnv
      : (envValue('IMA_OPENAPI_APIKEY_ENV') ?? 'IMA_OPENAPI_APIKEY')
    this.clientIdEnv = credentialRef(clientIdEnv)
    this.apiKeyEnv = credentialRef(apiKeyEnv)
    const credentialDir = resolved.credentialDir !== undefined && resolved.credentialDir !== ''
      ? resolved.credentialDir
      : join(homedir(), '.config', 'ima')
    this.credentialDir = credentialDir
    this.timeoutMs = resolved.requestTimeoutMs
    this.maxResponseBytes = resolved.maxResponseBytes
    this.credentials = ctx.credentials
    // tools is mounted by the host bundle and may start after this plugin.
    ctx.inject(['tools'], (toolsCtx) => {
      toolsCtx.effect(() => {
        const disposeSearch = toolsCtx.tools.register(defineTool({
          name: 'search_knowledge',
          description: 'Search documents in one knowledge base. Use the baseId named for this conversation, and only that base. query is the question or keywords. Returns up to three matching titles and short excerpts.',
          parameters: {
            baseId: { type: 'string', required: true, description: 'Knowledge base id from the conversation.' },
            query: { type: 'string', required: true, description: 'Question or keywords to search for.' },
          },
          output: {
            schema: { type: 'json' },
            render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
          },
          execute: args => this.searchAnswer(args.baseId, args.query),
        }))
        const disposeImport = toolsCtx.tools.register(defineTool({
          name: 'import_knowledge',
          description: 'Import one local file into one knowledge base. Use the baseId named for this conversation, and only that base. path is the absolute path of a supported document such as .txt, .md, .docx, or .pdf. This writes the file into that base and returns its new document id.',
          parameters: {
            baseId: { type: 'string', required: true, description: 'Knowledge base id from the conversation.' },
            path: { type: 'string', required: true, description: 'Absolute path of the file to import.' },
          },
          output: {
            schema: { type: 'json' },
            render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
          },
          execute: args => this.importFile(args.baseId, args.path),
        }))
        const disposeRename = toolsCtx.tools.register(defineTool({
          name: 'rename_knowledge',
          description: 'Rename one knowledge base. Use the baseId named for this conversation unless the user names another base. name is the new display name, from 1 to 25 characters.',
          parameters: {
            baseId: { type: 'string', required: true, description: 'Knowledge base id from the conversation.' },
            name: { type: 'string', required: true, description: 'New display name, from 1 to 25 characters.' },
          },
          output: {
            schema: { type: 'json' },
            render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
          },
          execute: args => this.renameAnswer(args.baseId, args.name),
        }))
        return () => {
          disposeRename()
          disposeImport()
          disposeSearch()
        }
      }, 'kb-ima: knowledge tools')
    })
    // Deletion asks through the same question service as ask_user_question, so a
    // model call cannot remove a base until the user confirms.
    ctx.inject(['tools', 'userQuestions'], (toolsCtx) => {
      this.deleteConfirmation = toolsCtx.get('userQuestions') as DeleteConfirmation
      toolsCtx.effect(() => {
        const dispose = toolsCtx.tools.register(defineTool({
          name: 'delete_knowledge',
          description: 'Delete one knowledge base. Use the baseId named for this conversation unless the user names another base. name is the display name the user will see. Calling this tool asks the user first and deletes the base only after they confirm. The deletion cannot be undone.',
          parameters: {
            baseId: { type: 'string', required: true, description: 'Knowledge base id from the conversation.' },
            name: { type: 'string', required: true, description: 'Display name shown in the confirmation.' },
          },
          output: {
            schema: { type: 'json' },
            render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
          },
          execute: (args, exec) => this.deleteAnswer(args.baseId, args.name, exec.signal, exec.agent),
        }))
        return () => {
          dispose()
          this.deleteConfirmation = undefined
        }
      }, 'kb-ima: delete tool')
    })
  }

  /**
   * Search one base and return short excerpts for the model.
   * @param baseId - the base the conversation named.
   * @param query - the question or keywords.
   * @returns up to three titles and excerpts. Picture payloads are omitted.
   */
  private async searchAnswer(baseId: string, query: string): Promise<{
    documents: { id: string; title: string; excerpt: string }[]
  }> {
    if (baseId === '' || query.trim() === '') throw new Error('baseId and query are required')
    const page = await this.listDocuments(baseId as KnowledgeBaseId, { keyword: query })
    const documents: { id: string; title: string; excerpt: string }[] = []
    for (const doc of page.documents.slice(0, 3)) {
      const content = await this.readDocument(doc.id)
      const excerpt = content.chunks
        .map(chunk => chunk.content)
        .join('\n')
        .replace(/\[\[dsh-image:data:image\/(?:png|jpeg|gif|webp);base64,[A-Za-z0-9+/=]+\]\]/g, '')
        .trim()
        .slice(0, 500)
      documents.push({ id: doc.id, title: doc.title, excerpt })
    }
    return { documents }
  }

  /**
   * Read one local file and upload it into the named base.
   * @param baseId - the base the conversation named.
   * @param filePath - absolute or relative path of the file to import.
   * @returns the new document id and the file name stored in the base.
   */
  private async importFile(baseId: string, filePath: string): Promise<{ id: string; fileName: string }> {
    if (baseId === '' || filePath.trim() === '') throw new Error('baseId and path are required')
    const resolved = resolve(filePath.trim())
    let info: ReturnType<typeof statSync>
    try {
      info = statSync(resolved)
    } catch (error) {
      const missing = isRecord(error) && error.code === 'ENOENT'
      throw new Error(missing ? 'file does not exist' : 'file cannot be read')
    }
    if (!info.isFile()) throw new Error('path is not a file')
    const bytes = readFileSync(resolved)
    const fileName = basename(resolved)
    const uploaded = await this.uploadDocument(baseId as KnowledgeBaseId, {
      fileName,
      dataBase64: Buffer.from(bytes).toString('base64'),
    })
    return { id: uploaded.id, fileName }
  }

  /**
   * Rename the named base for the model.
   * @param baseId - the base the conversation named.
   * @param name - the new display name.
   * @returns the stored id and name.
   */
  private async renameAnswer(baseId: string, name: string): Promise<{ id: string; name: string }> {
    if (baseId === '' || name.trim() === '') throw new Error('baseId and name are required')
    const renamed = await this.rename({ id: baseId as KnowledgeBaseId, name })
    return { id: renamed.id, name: renamed.name }
  }

  /**
   * Ask the user, then delete the named base when they confirm.
   * @param baseId - the base the conversation named.
   * @param name - the display name shown in the question.
   * @param signal - cancellation for the question and the delete.
   * @param agent - the agent that owns the question, when the call has one.
   * @returns whether the base was deleted.
   */
  private async deleteAnswer(
    baseId: string,
    name: string,
    signal: AbortSignal | undefined,
    agent: unknown,
  ): Promise<{ deleted: boolean; id: string; name: string }> {
    const shown = name.trim()
    if (baseId === '' || shown === '') throw new Error('baseId and name are required')
    const questions = this.deleteConfirmation
    if (questions === undefined) throw new Error('deletion needs a confirmation')
    const answer = await questions.ask({
      questions: [{
        id: 'delete-knowledge',
        question: `删除知识库「${shown}」？`,
        detail: '删除后无法恢复。',
        header: '删除知识库',
        options: [
          { label: '删除', description: '删除这个知识库及其文档' },
          { label: '取消', description: '保留这个知识库' },
        ],
        intent: { kind: 'approval', approve: '删除', reject: '取消' },
      }],
      ...(agent === undefined ? {} : { agent }),
      ...(signal === undefined ? {} : { signal }),
    })
    const selected = answer.answers.find(item => item.id === 'delete-knowledge')?.selected ?? []
    if (!selected.includes('删除')) return { deleted: false, id: baseId, name: shown }
    await this.delete({ id: baseId as KnowledgeBaseId, currentName: shown })
    return { deleted: true, id: baseId, name: shown }
  }

  /**
   * External console for the manage action.
   * @returns the configured console URL, or null when the page should stay on the OpenAPI.
   */
  webUi(): string | null {
    return this.webUiUrl
  }

  async list(): Promise<readonly KnowledgeBaseView[]> {
    const auth = await this.resolveAuth()
    const addable = await this.collectPages(auth, 'get_addable_knowledge_base_list', cursor => ({
      cursor,
      limit: LIST_LIMIT,
    }), data => arrayField(data, 'addable_knowledge_base_list', 'get_addable_knowledge_base_list'))
    const rows = addable.length > 0
      ? addable
      : await this.collectPages(auth, 'search_knowledge_base', cursor => ({
        query: '',
        cursor,
        limit: SEARCH_BASE_LIMIT,
      }), data => arrayField(data, 'info_list', 'search_knowledge_base'))
    const bases = rows.map(parseBase)
    const descriptions = await this.descriptions(auth, bases.map(base => base.id))
    return bases.map((base) => {
      const description = descriptions.get(base.id)
      return description === undefined ? base : { ...base, description }
    })
  }

  async listDocuments(baseId: KnowledgeBaseId, query?: { keyword?: string }): Promise<KnowledgeDocumentPage> {
    const auth = await this.resolveAuth()
    const keyword = query?.keyword
    const documents = keyword !== undefined && keyword !== ''
      ? await this.searchDocuments(auth, baseId, keyword)
      : await this.walkDocuments(auth, baseId)
    return { documents, total: documents.length }
  }

  async readDocument(documentId: KnowledgeDocumentId, query?: { page?: number }): Promise<KnowledgeDocumentContent> {
    const auth = await this.resolveAuth()
    const page = query?.page ?? 1
    const loaded = await this.loadDocument(auth, documentId)
    const identity = {
      id: documentId,
      title: loaded.title,
      ...(loaded.sourceUrl === undefined ? {} : { sourceUrl: loaded.sourceUrl }),
    }
    if (page !== 1) {
      return { ...identity, chunks: [], total: loaded.content === '' ? 0 : 1, page, pageSize: 1 }
    }
    const chunks = loaded.content === '' ? [] : [{ index: 1, content: loaded.content }]
    return { ...identity, chunks, total: chunks.length, page: 1, pageSize: 1 }
  }

  /**
   * Create a personal knowledge base. The name is 1 to 25 characters; a
   * description, when present, is at most 150.
   * @param input - the display name and an optional description.
   * @returns the new base.
   */
  override async create(input: { readonly name: string; readonly description?: string }): Promise<KnowledgeBaseView> {
    const name = input.name.trim()
    if (name.length < 1 || name.length > 25) {
      throw new ImaKnowledgeBaseError('知识库名称需要 1 到 25 个字')
    }
    const description = input.description?.trim() ?? ''
    if (description.length > 150) {
      throw new ImaKnowledgeBaseError('知识库简介不能超过 150 个字')
    }
    const auth = await this.resolveAuth()
    const data = await this.post(auth, WIKI_PATH, 'create_knowledge_base', {
      name,
      type: PERSONAL_BASE_TYPE,
      ...(description === '' ? {} : { description }),
    })
    const id = typeof data.id === 'string' && data.id !== ''
      ? data.id
      : (typeof data.knowledge_base_id === 'string' ? data.knowledge_base_id : '')
    if (id === '') throw new ImaKnowledgeBaseError('create_knowledge_base returned no id')
    const createdName = typeof data.name === 'string' && data.name !== '' ? data.name : name
    return {
      id: id as KnowledgeBaseId,
      name: createdName,
      ...(description === '' ? {} : { description }),
    }
  }

  /**
   * Rename one knowledge base. The name is 1 to 25 characters.
   * @param input - the base, the new name, and the name last shown when the caller has one.
   * @returns the base with the stored name.
   */
  override async rename(input: {
    readonly id: KnowledgeBaseId
    readonly name: string
    readonly currentName?: string
  }): Promise<KnowledgeBaseView> {
    const name = input.name.trim()
    if (name.length < 1 || name.length > 25) {
      throw new ImaKnowledgeBaseError('知识库名称需要 1 到 25 个字')
    }
    const currentName = input.currentName?.trim() ?? ''
    const auth = await this.resolveAuth()
    await this.post(auth, WIKI_PATH, 'update_knowledge_base_basic_info', {
      update_fields: [1],
      id: input.id,
      name,
      ...(currentName === '' ? {} : { current_name: currentName }),
    })
    return { id: input.id, name }
  }

  /**
   * Delete one knowledge base. The caller has already confirmed.
   * @param input - the base, and the name last shown when the caller has one.
   * @returns the id that was removed.
   */
  override async delete(input: {
    readonly id: KnowledgeBaseId
    readonly currentName?: string
  }): Promise<{ id: KnowledgeBaseId }> {
    if (input.id === '') throw new ImaKnowledgeBaseError('知识库 id 不能为空')
    const currentName = input.currentName?.trim() ?? ''
    const auth = await this.resolveAuth()
    await this.post(auth, WIKI_PATH, 'delete_knowledge_base', {
      id: input.id,
      ...(currentName === '' ? {} : { current_name: currentName }),
    })
    return { id: input.id }
  }

  /**
   * Upload one file into a knowledge base: reserve a media id, PUT the bytes
   * to the short-lived COS location, then commit the file.
   * @param baseId - the base from a previous {@link list} read.
   * @param file - the file name and its base64 body.
   * @returns the new media identity.
   */
  override async uploadDocument(
    baseId: KnowledgeBaseId,
    file: { readonly fileName: string; readonly dataBase64: string },
  ): Promise<{ id: KnowledgeDocumentId }> {
    const fileName = sanitizeFileName(file.fileName)
    const spec = uploadSpec(fileName)
    const bytes = decodeBase64(file.dataBase64)
    if (bytes.byteLength > this.maxResponseBytes) {
      throw new ImaKnowledgeBaseError(`文件超过 ${this.maxResponseBytes} 字节，无法上传`)
    }
    const auth = await this.resolveAuth()
    const repeated = await this.post(auth, WIKI_PATH, 'check_repeated_names', {
      knowledge_base_id: baseId,
      params: [{ name: fileName, media_type: spec.mediaType }],
    })
    if (nameIsRepeated(repeated.results, fileName)) {
      throw new ImaKnowledgeBaseError('知识库里已有同名文件')
    }
    const created = await this.post(auth, WIKI_PATH, 'create_media', {
      file_name: fileName,
      file_size: bytes.byteLength,
      content_type: spec.contentType,
      knowledge_base_id: baseId,
      file_ext: spec.ext,
    })
    const mediaId = typeof created.media_id === 'string' ? created.media_id : ''
    if (mediaId === '' || !isRecord(created.cos_credential)) {
      throw new ImaKnowledgeBaseError('create_media returned no upload credential')
    }
    const cosKey = await this.putCos(created.cos_credential, bytes, spec.contentType)
    await this.post(auth, WIKI_PATH, 'add_knowledge', {
      media_type: spec.mediaType,
      media_id: mediaId,
      title: fileName,
      knowledge_base_id: baseId,
      file_info: {
        cos_key: cosKey,
        file_size: bytes.byteLength,
        file_name: fileName,
        last_modify_time: Math.floor(Date.now() / 1000),
      },
    })
    return { id: mediaId as KnowledgeDocumentId }
  }

  /**
   * Resolve both OpenAPI credentials for one operation.
   * @returns the client id and key.
   */
  private async resolveAuth(): Promise<{ clientId: string; apiKey: string }> {
    const fromSeam = async (ref: CredentialRef): Promise<string | undefined> => {
      const hit = await this.credentials.resolve(ref)
      return hit !== undefined && hit.value !== '' ? hit.value : undefined
    }
    const clientId = await fromSeam(this.clientIdEnv) ?? readCredentialFile(this.credentialDir, 'client_id')
    const apiKey = await fromSeam(this.apiKeyEnv) ?? readCredentialFile(this.credentialDir, 'api_key')
    if (clientId === undefined || apiKey === undefined) {
      throw new ImaKnowledgeBaseError(
        '未配置 IMA 凭证。请打开 https://ima.qq.com/agent-interface 获取 Client ID 和 API Key，写入 ~/.config/ima/client_id 与 api_key，或设置 IMA_OPENAPI_CLIENTID 与 IMA_OPENAPI_APIKEY。',
      )
    }
    return { clientId, apiKey }
  }

  /**
   * Page one cursor action until IMA reports the end, the cursor stalls, or the page cap.
   * @param auth - the operation's credentials.
   * @param action - the wiki action name.
   * @param bodyFor - the request body for one cursor.
   * @param rowsOf - extracts the page's rows.
   * @returns the concatenated rows.
   */
  private async collectPages(
    auth: { clientId: string; apiKey: string },
    action: string,
    bodyFor: (cursor: string) => Record<string, unknown>,
    rowsOf: (data: Record<string, unknown>) => readonly unknown[],
  ): Promise<readonly unknown[]> {
    const rows: unknown[] = []
    let cursor = ''
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const data = await this.post(auth, WIKI_PATH, action, bodyFor(cursor))
      rows.push(...rowsOf(data))
      if (data.is_end === true) break
      const next = typeof data.next_cursor === 'string' ? data.next_cursor : ''
      if (next === '' || next === cursor) break
      cursor = next
    }
    return rows
  }

  /**
   * Fill descriptions from `get_knowledge_base`, 20 ids at a time.
   * @param auth - the operation's credentials.
   * @param ids - base ids already validated.
   * @returns descriptions keyed by id. Blank descriptions are omitted.
   */
  private async descriptions(
    auth: { clientId: string; apiKey: string },
    ids: readonly string[],
  ): Promise<ReadonlyMap<string, string>> {
    const found = new Map<string, string>()
    for (let offset = 0; offset < ids.length; offset += INFO_BATCH) {
      const batch = ids.slice(offset, offset + INFO_BATCH)
      const data = await this.post(auth, WIKI_PATH, 'get_knowledge_base', { ids: batch })
      const infos = data.infos
      if (!isRecord(infos)) {
        throw new ImaKnowledgeBaseError('get_knowledge_base returned a response without an infos object')
      }
      for (const [id, info] of Object.entries(infos)) {
        if (!isRecord(info)) continue
        if (typeof info.description === 'string' && info.description !== '') found.set(id, info.description)
      }
    }
    return found
  }

  /**
   * Walk a base's folders, breadth first, and collect file entries.
   * @param auth - the operation's credentials.
   * @param baseId - the base whose root starts the walk.
   * @returns the documents found before the page or document cap.
   */
  private async walkDocuments(
    auth: { clientId: string; apiKey: string },
    baseId: KnowledgeBaseId,
  ): Promise<KnowledgeDocumentView[]> {
    const documents: KnowledgeDocumentView[] = []
    const seenFolders = new Set<string>()
    const queue: Array<string | undefined> = [undefined]
    let requests = 0
    while (queue.length > 0 && documents.length < MAX_DOCUMENTS && requests < MAX_PAGES) {
      const folderId = queue.shift()
      let cursor = ''
      for (;;) {
        if (documents.length >= MAX_DOCUMENTS || requests >= MAX_PAGES) break
        requests += 1
        const body: Record<string, unknown> = {
          cursor,
          limit: LIST_LIMIT,
          knowledge_base_id: baseId,
        }
        if (folderId !== undefined) body.folder_id = folderId
        const data = await this.post(auth, WIKI_PATH, 'get_knowledge_list', body)
        for (const entry of arrayField(data, 'knowledge_list', 'get_knowledge_list')) {
          const item = classifyEntry(entry)
          if (item.kind === 'file') {
            if (documents.length < MAX_DOCUMENTS) documents.push(item.document)
          } else if (!seenFolders.has(item.folderId)) {
            seenFolders.add(item.folderId)
            queue.push(item.folderId)
          }
        }
        if (data.is_end === true) break
        const next = typeof data.next_cursor === 'string' ? data.next_cursor : ''
        if (next === '' || next === cursor) break
        cursor = next
      }
    }
    return documents
  }

  /**
   * Search one base's documents by keyword.
   * @param auth - the operation's credentials.
   * @param baseId - the base to search.
   * @param keyword - the sidebar's keyword.
   * @returns matching documents.
   */
  private async searchDocuments(
    auth: { clientId: string; apiKey: string },
    baseId: KnowledgeBaseId,
    keyword: string,
  ): Promise<KnowledgeDocumentView[]> {
    const rows = await this.collectPages(auth, 'search_knowledge', cursor => ({
      query: keyword,
      cursor,
      knowledge_base_id: baseId,
    }), data => arrayField(data, 'info_list', 'search_knowledge'))
    return rows.slice(0, MAX_DOCUMENTS).map((entry) => {
      const item = classifyEntry(entry)
      if (item.kind !== 'file') {
        throw new ImaKnowledgeBaseError('search_knowledge returned an entry without a media_id')
      }
      return item.document
    })
  }

  /**
   * Read one media item's text. Notes use the note API. Word, text, Markdown,
   * and HTML are downloaded from an allowed https URL. Anything else keeps
   * its source URL and a short notice.
   * @param auth - the operation's credentials.
   * @param documentId - the media id from a previous list.
   * @returns the title, text, and optional source URL.
   */
  private async loadDocument(
    auth: { clientId: string; apiKey: string },
    documentId: KnowledgeDocumentId,
  ): Promise<{ title: string; content: string; sourceUrl?: string }> {
    const data = await this.post(auth, WIKI_PATH, 'get_media_info', { media_id: documentId })
    const notebook = isRecord(data.notebook_ext_info) ? data.notebook_ext_info.notebook_id : undefined
    if (data.media_type === NOTE_MEDIA_TYPE && typeof notebook === 'string' && notebook !== '') {
      const note = await this.post(auth, NOTE_PATH, 'get_doc_content', {
        note_id: notebook,
        target_content_format: 0,
      })
      if (typeof note.content !== 'string') {
        throw new ImaKnowledgeBaseError('get_doc_content returned a note without text')
      }
      return { title: documentId, content: note.content }
    }
    const urlInfo = isRecord(data.url_info) ? data.url_info : undefined
    const url = urlInfo !== undefined && typeof urlInfo.url === 'string' ? urlInfo.url : ''
    const sourceUrl = url !== '' && isHttpUrl(url) ? url : undefined
    const notice = {
      title: documentId,
      content: '请使用 IMA 客户端查看原文。',
      ...(sourceUrl === undefined ? {} : { sourceUrl }),
    }
    if (!isAllowedFileUrl(url)) return notice
    try {
      const bytes = await this.download(url, fileHeaders(urlInfo?.headers))
      const text = extractDocumentText(bytes, data.media_type, url)
      if (text === undefined || text === '') return notice
      return { title: documentId, content: text, sourceUrl: url }
    } catch (error) {
      if (error instanceof ImaKnowledgeBaseError && error.message.includes('exceeds')) throw error
      return notice
    }
  }

  /**
   * GET one original file. The OpenAPI key is not attached.
   * @param url - an https URL on an allowed host.
   * @param headers - headers IMA returned with the URL.
   * @returns the response bytes, under the configured cap.
   */
  private async download(url: string, headers: Record<string, string>): Promise<Uint8Array> {
    let response: Response
    try {
      response = await fetch(url, {
        method: 'GET',
        headers,
        redirect: 'follow',
        signal: AbortSignal.timeout(this.timeoutMs),
      })
    } catch (error) {
      const cause = error instanceof Error ? error.message : String(error)
      throw new ImaKnowledgeBaseError(`document download failed: ${cause}`)
    }
    const finalUrl = response.url !== '' ? response.url : url
    if (!isAllowedFileUrl(finalUrl)) {
      throw new ImaKnowledgeBaseError('document download left the IMA host')
    }
    if (!response.ok) {
      throw new ImaKnowledgeBaseError(`document download failed with HTTP ${response.status}`)
    }
    return readBytes(response, this.maxResponseBytes)
  }

  /**
   * PUT file bytes to the COS location `create_media` returned.
   * @param credential - the short-lived COS credential. It is not logged.
   * @param bytes - the file body.
   * @param contentType - the MIME type sent with the object.
   * @returns the object key committed by `add_knowledge`.
   */
  private async putCos(
    credential: Record<string, unknown>,
    bytes: Uint8Array,
    contentType: string,
  ): Promise<string> {
    const secretId = requiredString(credential, 'secret_id')
    const secretKey = requiredString(credential, 'secret_key')
    const token = requiredString(credential, 'token')
    const bucket = requiredString(credential, 'bucket_name')
    const region = requiredString(credential, 'region')
    const cosKey = requiredString(credential, 'cos_key')
    if (!isCosLabel(bucket) || !isCosLabel(region)) {
      throw new ImaKnowledgeBaseError('create_media returned an invalid upload location')
    }
    const pathname = cosPath(cosKey)
    const hostname = `${bucket}.cos.${region}.myqcloud.com`
    const now = Math.floor(Date.now() / 1000)
    const authorization = cosAuthorization({
      secretId,
      secretKey,
      pathname,
      headers: [
        ['content-length', String(bytes.byteLength)],
        ['host', hostname],
      ],
      startTime: cosTime(credential.start_time, now),
      expiredTime: cosTime(credential.expired_time, now + 3600),
    })
    let response: Response
    try {
      response = await fetch(`https://${hostname}${pathname}`, {
        method: 'PUT',
        headers: {
          'content-type': contentType,
          authorization,
          'x-cos-security-token': token,
        },
        body: new Blob([copiedBytes(bytes)]),
        redirect: 'manual',
        signal: AbortSignal.timeout(this.timeoutMs),
      })
    } catch (error) {
      const cause = error instanceof Error ? error.message : String(error)
      throw new ImaKnowledgeBaseError(`COS upload failed: ${cause}`)
    }
    if (response.status < 200 || response.status >= 300) {
      throw new ImaKnowledgeBaseError(`COS upload failed with HTTP ${response.status}`)
    }
    return cosKey
  }

  /**
   * POST one IMA action and return its `data` object.
   * @param auth - the operation's credentials. Sent only as headers.
   * @param basePath - `/openapi/wiki/v1` or `/openapi/note/v1`.
   * @param action - the action name.
   * @param body - the JSON body.
   * @returns the `data` object. An empty object stands in for a missing one.
   */
  private async post(
    auth: { clientId: string; apiKey: string },
    basePath: string,
    action: string,
    body: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const path = `${basePath}/${action}`
    const url = `${this.baseUrl}${path}`
    let response: Response
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: {
          accept: 'application/json',
          'content-type': 'application/json; charset=utf-8',
          'ima-openapi-clientid': auth.clientId,
          'ima-openapi-apikey': auth.apiKey,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeoutMs),
      })
    } catch (error) {
      const cause = error instanceof Error ? error.message : String(error)
      throw new ImaKnowledgeBaseError(`POST ${path} failed: ${cause}`)
    }
    if (!response.ok) {
      throw new ImaKnowledgeBaseError(`POST ${path} failed with HTTP ${response.status}`, response.status)
    }
    const text = await readBounded(response, url, this.maxResponseBytes)
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch {
      throw new ImaKnowledgeBaseError(`POST ${path} returned a non-JSON body`)
    }
    if (!isRecord(parsed) || typeof parsed.code !== 'number') {
      throw new ImaKnowledgeBaseError(`POST ${path} returned a response without a code`)
    }
    if (parsed.code !== 0) {
      const msg = typeof parsed.msg === 'string' && parsed.msg !== '' ? parsed.msg : `IMA code ${parsed.code}`
      throw new ImaKnowledgeBaseError(msg)
    }
    if (parsed.data === undefined || parsed.data === null) return {}
    if (!isRecord(parsed.data)) {
      throw new ImaKnowledgeBaseError(`POST ${path} returned a data value that is not an object`)
    }
    return parsed.data
  }
}

/**
 * Read one response body under the byte bound.
 * @param response - the response whose body to read.
 * @param url - the request URL, for the error message.
 * @param maxBytes - the configured cap.
 * @returns the decoded body text.
 */
async function readBounded(response: Response, url: string, maxBytes: number): Promise<string> {
  if (response.body === null) return ''
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let total = 0
  const parts: string[] = []
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > maxBytes) {
      await reader.cancel()
      throw new ImaKnowledgeBaseError(`response from ${url} exceeds the ${maxBytes}-byte limit`)
    }
    parts.push(decoder.decode(value, { stream: true }))
  }
  parts.push(decoder.decode())
  return parts.join('')
}

/**
 * Read one array field, or fail when the contract omits it.
 * @param data - the response `data` object.
 * @param field - the array field name.
 * @param action - the action, for the error.
 * @returns the array.
 */
function arrayField(data: Record<string, unknown>, field: string, action: string): readonly unknown[] {
  const value = data[field]
  if (!Array.isArray(value)) {
    throw new ImaKnowledgeBaseError(`${action} returned a response without ${field}`)
  }
  return value
}

/**
 * Validate one listed base. The id is required; a blank name falls back to it.
 * @param input - one addable or searched base.
 * @returns the sidebar view, without a description (those arrive separately).
 */
function parseBase(input: unknown): KnowledgeBaseView {
  if (!isRecord(input) || typeof input.id !== 'string' || input.id === '') {
    throw new ImaKnowledgeBaseError('IMA returned a knowledge base without an id')
  }
  const id = input.id as KnowledgeBaseId
  const name = typeof input.name === 'string' && input.name !== '' ? input.name : input.id
  return { id, name }
}

/** One knowledge-list entry: a file the sidebar can open, or a folder to walk. */
type ListedEntry =
  | { kind: 'file'; document: KnowledgeDocumentView }
  | { kind: 'folder'; folderId: string }

/**
 * Split one knowledge-list or search row into a file or a folder.
 * @param input - the unvalidated row.
 * @returns the classified entry.
 */
function classifyEntry(input: unknown): ListedEntry {
  if (!isRecord(input)) {
    throw new ImaKnowledgeBaseError('get_knowledge_list returned an entry that is not an object')
  }
  if (typeof input.media_id === 'string' && input.media_id !== '') {
    const title = typeof input.title === 'string' && input.title !== '' ? input.title : input.media_id
    return {
      kind: 'file',
      document: { id: input.media_id as KnowledgeDocumentId, title },
    }
  }
  if (typeof input.folder_id === 'string' && input.folder_id !== '') {
    return { kind: 'folder', folderId: input.folder_id }
  }
  throw new ImaKnowledgeBaseError('get_knowledge_list returned an entry without a media_id or folder_id')
}

/**
 * Whether a media URL is safe to show as a source link.
 * @param value - the candidate URL.
 * @returns true for http(s) URLs.
 */
function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return url.protocol === 'http:' || url.protocol === 'https:'
  } catch {
    return false
  }
}

/**
 * Whether a media URL may be downloaded. Only https on IMA or Tencent COS,
 * with no userinfo.
 * @param value - the candidate URL.
 * @returns true when this provider may GET it.
 */
function isAllowedFileUrl(value: string): boolean {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return false
  }
  if (url.protocol !== 'https:' || url.username !== '' || url.password !== '') return false
  const host = url.hostname.toLowerCase()
  return host === 'ima.qq.com' || host.endsWith('.ima.qq.com') || host.endsWith('.myqcloud.com')
}

/**
 * Copy the string headers IMA attached to a download URL. Hop-by-hop headers
 * and `authorization` are dropped so this request cannot carry the OpenAPI key.
 * @param value - `url_info.headers`, when present.
 * @returns the headers to send.
 */
function fileHeaders(value: unknown): Record<string, string> {
  if (!isRecord(value)) return {}
  const headers: Record<string, string> = {}
  for (const [name, header] of Object.entries(value)) {
    if (typeof header !== 'string' || header.length === 0 || header.length > 4096) continue
    if (!/^[A-Za-z0-9-]+$/.test(name)) continue
    const lower = name.toLowerCase()
    if (lower === 'host' || lower === 'content-length' || lower === 'connection' || lower === 'authorization') continue
    headers[name] = header
  }
  return headers
}

/**
 * Read one response body as bytes under the cap.
 * @param response - the response whose body to read.
 * @param maxBytes - the configured cap.
 * @returns the bytes.
 */
async function readBytes(response: Response, maxBytes: number): Promise<Uint8Array> {
  if (response.body === null) return new Uint8Array()
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > maxBytes) {
      await reader.cancel()
      throw new ImaKnowledgeBaseError(`document exceeds the ${maxBytes}-byte limit`)
    }
    chunks.push(value)
  }
  const bytes = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return bytes
}

/**
 * Extract readable text from a downloaded original.
 * @param bytes - the file body.
 * @param mediaType - IMA's media type, when the response carried one.
 * @param url - the download URL, used for the extension.
 * @returns the text, or undefined when this file has no readable text.
 */
function extractDocumentText(bytes: Uint8Array, mediaType: unknown, url: string): string | undefined {
  const query = url.indexOf('?')
  const path = (query === -1 ? url : url.slice(0, query)).toLowerCase()
  const media = typeof mediaType === 'number' ? mediaType : undefined
  if (media === WORD_MEDIA_TYPE || path.endsWith('.docx')) {
    const text = docxText(bytes)
    return text === undefined ? undefined : capText(text)
  }
  if ((media !== undefined && TEXT_MEDIA_TYPES.has(media)) || path.endsWith('.txt') || path.endsWith('.md') || path.endsWith('.markdown')) {
    return capText(new TextDecoder().decode(bytes))
  }
  if (media === HTML_MEDIA_TYPE || path.endsWith('.html') || path.endsWith('.htm')) {
    return capText(stripTags(new TextDecoder().decode(bytes)))
  }
  return undefined
}

/**
 * Read the Word body, its relationships, and `word/media` pictures.
 * @param bytes - the docx zip.
 * @returns paragraph text with `[[dsh-image:data:image/...]]` markers, or undefined.
 */
function docxText(bytes: Uint8Array): string | undefined {
  const parts = collectZip(bytes, name => name === 'word/document.xml'
    || name === 'word/_rels/document.xml.rels'
    || name.startsWith('word/media/'))
  const xml = parts.get('word/document.xml')
  if (xml === undefined) return undefined
  return embedDocx(new TextDecoder().decode(xml), docxImages(parts))
}

/**
 * Read accepted stored or deflated entries from a zip local-file walk.
 * @param bytes - the zip bytes.
 * @param accept - the entry paths to keep.
 * @returns the inflated entries. A truncated header stops the walk.
 */
function collectZip(bytes: Uint8Array, accept: (name: string) => boolean): Map<string, Uint8Array> {
  const found = new Map<string, Uint8Array>()
  if (bytes.byteLength < 30) return found
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let offset = 0
  while (offset + 30 <= bytes.byteLength && view.getUint32(offset, true) === 0x04034b50) {
    const method = view.getUint16(offset + 8, true)
    const compressedSize = view.getUint32(offset + 18, true)
    const nameLength = view.getUint16(offset + 26, true)
    const extraLength = view.getUint16(offset + 28, true)
    const nameStart = offset + 30
    const dataStart = nameStart + nameLength + extraLength
    if (dataStart > bytes.byteLength || compressedSize === 0) return found
    const entryName = new TextDecoder().decode(bytes.subarray(nameStart, nameStart + nameLength))
    const next = dataStart + compressedSize
    if (next > bytes.byteLength) return found
    if (accept(entryName)) {
      const slice = bytes.subarray(dataStart, next)
      try {
        const raw = method === 0 ? slice : method === 8 ? inflateRawSync(slice) : undefined
        if (raw !== undefined) found.set(entryName, raw)
      } catch (error) {
        // A truncated deflate stream is not a readable entry.
        void error
      }
    }
    offset = next
  }
  return found
}

/**
 * Map relationship ids to data URLs for png, jpeg, gif, and webp pictures.
 * @param parts - the docx entries collected for one file.
 * @returns relationship id to `data:image/...;base64,...`.
 */
function docxImages(parts: Map<string, Uint8Array>): Map<string, string> {
  const rels = parts.get('word/_rels/document.xml.rels')
  const images = new Map<string, string>()
  if (rels === undefined) return images
  const tags = new TextDecoder().decode(rels).match(/<Relationship\b[^>]*>/g) ?? []
  for (const tag of tags) {
    const id = tagAttr(tag, 'Id')
    const type = tagAttr(tag, 'Type')
    const target = tagAttr(tag, 'Target')
    if (id === undefined || type === undefined || target === undefined || !type.endsWith('/image')) continue
    const mime = imageMime(target)
    const media = parts.get(mediaPath(target))
    if (mime === undefined || media === undefined) continue
    images.set(id, `data:${mime};base64,${Buffer.from(media).toString('base64')}`)
  }
  return images
}

/**
 * Read one double-quoted attribute from a relationship tag.
 * @param tag - the opening tag.
 * @param name - the attribute name.
 * @returns the attribute value, or undefined when it is absent.
 */
function tagAttr(tag: string, name: string): string | undefined {
  return new RegExp(`\\b${name}="([^"]*)"`).exec(tag)?.[1]
}

/**
 * The data-URL mime for a picture path.
 * @param name - the relationship target.
 * @returns the mime, or undefined for vector and other files.
 */
function imageMime(name: string): string | undefined {
  const lower = name.toLowerCase()
  if (lower.endsWith('.png')) return 'image/png'
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg'
  if (lower.endsWith('.gif')) return 'image/gif'
  if (lower.endsWith('.webp')) return 'image/webp'
  return undefined
}

/**
 * Resolve a relationship target against `word/document.xml`.
 * @param target - the `Target` attribute.
 * @returns the zip entry path.
 */
function mediaPath(target: string): string {
  const cleaned = target.replace(/\\/g, '/').replace(/^\/+/, '')
  const parts = cleaned.startsWith('word/') ? cleaned.split('/') : ['word', ...cleaned.split('/')]
  const stack: string[] = []
  for (const part of parts) {
    if (part === '' || part === '.') continue
    if (part === '..') {
      stack.pop()
      continue
    }
    stack.push(part)
  }
  return stack.join('/')
}

/**
 * Replace Word drawings and legacy pictures with reader image markers.
 * @param xml - `word/document.xml`.
 * @param images - relationship id to data URL.
 * @returns the paragraph text, with one marker where a picture was.
 */
function embedDocx(xml: string, images: Map<string, string>): string {
  let used = 0
  const place = (block: string): string => {
    if (used >= MAX_EMBEDDED_IMAGES) return ''
    const id = /r:(?:embed|link|id)="([^"]+)"/.exec(block)?.[1]
    if (id === undefined) return ''
    const data = images.get(id)
    if (data === undefined) return ''
    used += 1
    return `\n[[dsh-image:${data}]]\n`
  }
  return docxPlain(xml
    .replace(/<mc:Fallback\b[^>]*>[\s\S]*?<\/mc:Fallback>/g, '')
    .replace(/<w:drawing\b[\s\S]*?<\/w:drawing>/g, place)
    .replace(/<w:pict\b[\s\S]*?<\/w:pict>/g, place))
}

/**
 * Turn a WordprocessingML document into plain text.
 * @param xml - `word/document.xml`, after picture markers are inserted.
 * @returns the paragraph text.
 */
function docxPlain(xml: string): string {
  return decodeXml(xml
    .replace(/<w:tab\b[^>]*\/>/g, '\t')
    .replace(/<w:br\b[^>]*\/>/g, '\n')
    .replace(/<\/w:p>/g, '\n')
    .replace(/<[^>]+>/g, ''))
}

/**
 * Drop tags and scripts from an HTML file.
 * @param value - the HTML source.
 * @returns the visible text.
 */
function stripTags(value: string): string {
  return decodeXml(value
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<[^>]+>/g, ' '))
    .replace(/[ \t]{2,}/g, ' ')
}

/**
 * Decode the XML escapes a document body uses.
 * @param value - text that may contain entities.
 * @returns the decoded text.
 */
function decodeXml(value: string): string {
  return value
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_match, hex: string) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_match, dec: string) => String.fromCodePoint(Number(dec)))
}

/**
 * Trim extracted text and cap it.
 * @param value - the extracted text.
 * @returns the text the reader shows. Blank input stays blank.
 */
function capText(value: string): string {
  if (!value.includes('[[dsh-image:')) {
    const trimmed = value.trim()
    if (trimmed.length <= MAX_TEXT_CHARS) return trimmed
    return `${trimmed.slice(0, MAX_TEXT_CHARS)}\n\n（正文过长，已截断）`
  }
  const marker = /\[\[dsh-image:data:image\/(?:png|jpeg|gif|webp);base64,[A-Za-z0-9+/=]+\]\]/g
  const markers = [...value.matchAll(marker)].map(hit => hit[0])
  const parts = value.split(marker)
  let count = 0
  let truncated = false
  let out = ''
  for (const [index, part] of parts.entries()) {
    if (!truncated) {
      const room = MAX_TEXT_CHARS - count
      if (part.length > room) {
        out += part.slice(0, room)
        truncated = true
      } else {
        out += part
        count += part.length
      }
    }
    const image = markers[index]
    if (image !== undefined) out += image
  }
  const trimmed = out.trim()
  return truncated ? `${trimmed}\n\n（正文过长，已截断）` : trimmed
}

/**
 * Keep the last path segment of an upload name.
 * @param name - the name the file picker reported.
 * @returns the file name IMA stores.
 */
function sanitizeFileName(name: string): string {
  let base = ''
  for (const part of name.replace(/\\/g, '/').split('/')) base = part
  const trimmed = base.trim()
  if (trimmed === '' || trimmed === '.' || trimmed === '..' || trimmed.length > 1024 || /[\u0000-\u001f]/.test(trimmed)) {
    throw new ImaKnowledgeBaseError('文件名无效')
  }
  return trimmed
}

/**
 * Map a file name to the IMA media type and MIME type.
 * @param fileName - the sanitized file name.
 * @returns the extension, media type, and content type.
 */
function uploadSpec(fileName: string): { ext: string; mediaType: number; contentType: string } {
  const dot = fileName.lastIndexOf('.')
  const ext = dot > 0 ? fileName.slice(dot + 1).toLowerCase() : ''
  const spec = UPLOAD_TYPES[ext]
  if (spec === undefined) throw new ImaKnowledgeBaseError('暂不支持上传这种文件')
  return { ext, ...spec }
}

/**
 * Decode a standard base64 body.
 * @param value - base64 without a data-URL prefix.
 * @returns the file bytes.
 */
function decodeBase64(value: string): Uint8Array {
  const cleaned = value.replace(/\s/g, '')
  if (cleaned.length === 0 || cleaned.length % 4 === 1 || !/^[A-Za-z0-9+/]+={0,2}$/.test(cleaned)) {
    throw new ImaKnowledgeBaseError('上传内容不是有效的文件数据')
  }
  return new Uint8Array(Buffer.from(cleaned, 'base64'))
}

/**
 * Copy bytes into a fresh `ArrayBuffer` that `Blob` accepts.
 * @param bytes - the file body.
 * @returns an `ArrayBuffer` of the same bytes.
 */
function copiedBytes(bytes: Uint8Array): ArrayBuffer {
  const copy = new ArrayBuffer(bytes.byteLength)
  new Uint8Array(copy).set(bytes)
  return copy
}

/**
 * Whether `check_repeated_names` reported this file name.
 * @param results - the `results` array, when the response carried one.
 * @param fileName - the name being uploaded.
 * @returns true when a row marks that name repeated.
 */
function nameIsRepeated(results: unknown, fileName: string): boolean {
  if (!Array.isArray(results)) return false
  return results.some(row => isRecord(row) && row.name === fileName && row.is_repeated === true)
}

/**
 * Read one required string field off a credential object.
 * @param record - the credential.
 * @param field - the field name.
 * @returns the string. The value is not included in the error.
 */
function requiredString(record: Record<string, unknown>, field: string): string {
  const value = record[field]
  if (typeof value !== 'string' || value === '') {
    throw new ImaKnowledgeBaseError('create_media returned an incomplete upload credential')
  }
  return value
}

/**
 * Whether a value is a single DNS label COS accepts in a bucket or region.
 * @param value - the candidate.
 * @returns true for a short lowercase label.
 */
function isCosLabel(value: string): boolean {
  return /^[a-z0-9][a-z0-9-]{1,62}$/.test(value)
}

/**
 * Encode a COS object key as a URL path.
 * @param cosKey - the key `create_media` returned.
 * @returns the path, beginning with `/`.
 */
function cosPath(cosKey: string): string {
  if (cosKey.startsWith('/') || cosKey.includes('\\') || cosKey.includes('..') || cosKey.length > 1024) {
    throw new ImaKnowledgeBaseError('create_media returned an invalid object key')
  }
  return `/${cosKey.split('/').map(segment => encodeURIComponent(segment)).join('/')}`
}

/**
 * Use a credential timestamp when it is a finite second count.
 * @param value - the credential field.
 * @param fallback - the local clock, in seconds.
 * @returns the decimal timestamp.
 */
function cosTime(value: unknown, fallback: number): string {
  if (typeof value === 'number' && Number.isFinite(value)) return String(Math.floor(value))
  if (typeof value === 'string' && /^\d+$/.test(value)) return value
  return String(fallback)
}

/**
 * Build the COS `Authorization` header for a PUT.
 * @param input - the signed request facts. The secret is not returned.
 * @returns the header value.
 */
function cosAuthorization(input: {
  secretId: string
  secretKey: string
  pathname: string
  headers: readonly (readonly [string, string])[]
  startTime: string
  expiredTime: string
}): string {
  const keyTime = `${input.startTime};${input.expiredTime}`
  const signKey = createHmac('sha1', input.secretKey).update(keyTime).digest('hex')
  // Callers pass header names in sorted order; the signature lists them that way.
  const httpHeaders = input.headers.map(([key, value]) => `${key.toLowerCase()}=${encodeURIComponent(value)}`).join('&')
  const headerKeys = input.headers.map(([key]) => key)
  const httpString = `put\n${input.pathname}\n\n${httpHeaders}\n`
  const stringToSign = `sha1\n${keyTime}\n${createHash('sha1').update(httpString).digest('hex')}\n`
  const signature = createHmac('sha1', signKey).update(stringToSign).digest('hex')
  return [
    'q-sign-algorithm=sha1',
    `q-ak=${input.secretId}`,
    `q-sign-time=${keyTime}`,
    `q-key-time=${keyTime}`,
    `q-header-list=${headerKeys.map(key => key.toLowerCase()).join(';')}`,
    'q-url-param-list=',
    `q-signature=${signature}`,
  ].join('&')
}
