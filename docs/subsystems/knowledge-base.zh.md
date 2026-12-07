# 知识库

[English](knowledge-base.md) | 中文

知识库能力列出部署的知识服务所暴露的库,让客户端知道自己能读什么。类型定义位于 [`packages/kb/kb/src/types.ts`](../../packages/kb/kb/src/types.ts)。桌面 bundle 挂载 `dsh-kb-ima`,它调用腾讯 IMA 的 OpenAPI。`dsh-kb-weknora` 仍是自托管 WeKnora 提供者,当前不挂载。宿主 Remote 网关(`dsh-kb-gateway`)与 Web 客户端侧边栏知识分区是消费方。检索动词在消费方需要时加入本定义。

## 标识

`KnowledgeBaseId` 是由后端服务分配的[品牌 id](core.zh.md#branded-ids);消费方将其视为不透明 id,回传 id 而非名称。列出的库就是所配置凭据可读的全部,企业可见性规则留在知识服务一侧。

```ts type-equiv
/** One knowledge base as consumers present it. */
interface KnowledgeBaseView {
  readonly id: KnowledgeBaseId
  /** Display name; falls back to the id when the deployment names no base. */
  readonly name: string
  readonly description?: string
}
```

## 提供者

`dsh-kb-ima` 通过有界 `POST` 调用 `https://ima.qq.com/openapi/wiki/v1` 列出库和文档,并通过 `/openapi/note/v1/get_doc_content` 读取笔记正文。每次调用都有墙钟时间上界、响应体大小上界,以及经[凭据](credentials.zh.md)接缝的逐次凭据解析;接缝没有值时再读 `~/.config/ima/client_id` 与 `api_key`。Client ID 和 API Key 只作为 `ima-openapi-clientid` 与 `ima-openapi-apikey` 发给配置的主机。Word 原文（含内嵌图片），以及文本、Markdown 和 HTML 原文从 `ima.qq.com` 或 `myqcloud.com` 的 https 地址下载,请求使用 IMA 返回的请求头,不附带 OpenAPI 密钥。`uploadDocument` 经 `create_media`、一次 COS PUT 和 `add_knowledge` 上传文件。缺少 id、缺少列表数组或业务码非 0 都会响亮失败。yml 缺席的连接字段先经 `$IMA_OPENAPI_BASE_URL` 和凭据引用名解析,再到公共主机与 `IMA_OPENAPI_CLIENTID` / `IMA_OPENAPI_APIKEY`。

## 文档

`listDocuments(baseId, query?)` 经后端支持关键词过滤、有分页上界的列表接口读取一个知识库的文档。显示标题回退为后端的文件名,再回退为 id;条目种类(`file`/`url`/`manual`)与小写扩展名分开传递,客户端用自己的词汇为其命名。`readDocument(documentId, query?)` 组装一个文档的可读内容——身份事实(标题、摘要、网页条目的来源 URL)加一页有序文本块——客户端阅读器由此翻阅长文档。

## 客户端界面

网关将该定义投影到 `knowledgeBase` Remote 命名空间:`list` 返回库列表,`describe` 返回部署控制台 URL(未配置时为 null)。知识页面(位于 `@deepseek-ai/dsh-client-ui-knowledge-base`)在会话区渲染:侧边栏的知识入口行打开它,左列列出各库,右列显示所选库的文档浏览器并可以上传文档。列表可以新建个人知识库。其"提问"动作新建会话,输入框标明该库,输入框的 @ 菜单也能插入同一个库;输入框工具栏持续显示绑定知识库,点击可打开同一选择器切换。IMA 提供者注册的 `search_knowledge` 只检索该库,`import_knowledge` 把本机文件导入该库,`rename_knowledge` 修改该库名称,`delete_knowledge` 在用户确认后删除该库。库名右侧的「…」打开同一次改名和删除。

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.zh.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxknowledgebase--knowledgebase-abstract-seam"></a>

### `ctx.knowledgeBase` — `KnowledgeBase` (abstract seam)

The knowledge-base capability. Base ids are backend-assigned and opaque to consumers; visibility follows the credential the provider resolves, so the listed bases are exactly what the configured deployment may read.

```ts cordis-catalog
/**
 * List the knowledge bases the configured credential can see.
 * @returns the bases in the backend's own order.
 */
abstract list(): Promise<readonly KnowledgeBaseView[]>

/**
 * The deployment's browser-openable console for client manage actions, or
 * null when the deployment exposes none.
 * @returns the console URL, or null.
 */
abstract webUi(): string | null

/**
 * List one knowledge base's documents, newest-backend-order first page.
 * @param baseId - the opaque base identity from a previous {@link list} read.
 * @param query - optional keyword filter matched by the backend against
 *   document titles and content.
 * @returns one page of documents with the backend's total count.
 */
abstract listDocuments(baseId: KnowledgeBaseId, query?: { keyword?: string }): Promise<KnowledgeDocumentPage>

/**
 * Read one document's assembled content, one page of blocks at a time.
 * @param documentId - the opaque document identity from a previous
 *   {@link listDocuments} read.
 * @param query - optional 1-based page number; omission reads the first page.
 * @returns the page's blocks with the document's identity facts and totals.
 */
abstract readDocument(documentId: KnowledgeDocumentId, query?: { page?: number }): Promise<KnowledgeDocumentContent>

/**
 * Add one file to a knowledge base. A provider that cannot store files rejects.
 * @param baseId - the opaque base identity from a previous {@link list} read.
 * @param file - the file name and its base64 body, without a data-URL prefix.
 * @returns the new document identity.
 */
uploadDocument(baseId: KnowledgeBaseId, file: { readonly fileName: string; readonly dataBase64: string }): Promise<{ readonly id: KnowledgeDocumentId }>
```

Source: [`packages/kb/kb/src/index.ts`](../../packages/kb/kb/src/index.ts)
<!-- END GENERATED cordis-surface -->
