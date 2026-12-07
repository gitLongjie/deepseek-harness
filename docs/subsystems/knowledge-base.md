# Knowledge Base

English | [中文](knowledge-base.zh.md)

The knowledge-base capability lists the bases a deployment's knowledge service exposes, so a client can name what it may read. The types live in [`packages/kb/kb/src/types.ts`](../../packages/kb/kb/src/types.ts). The desktop bundle mounts `dsh-kb-ima`, which speaks Tencent IMA's OpenAPI. `dsh-kb-weknora` remains the self-hosted WeKnora provider and is not mounted. The host Remote gateway (`dsh-kb-gateway`) and the web client's sidebar knowledge section are consumers. Retrieval verbs join this definition when a consumer needs them.

## Identities

`KnowledgeBaseId` is a [branded id](core.md#branded-ids) assigned by the backend service; consumers treat it as opaque and submit it back rather than a name. The listed bases are exactly what the configured credential may read, so enterprise visibility rules stay on the knowledge service.

```ts type-equiv
/** One knowledge base as consumers present it. */
interface KnowledgeBaseView {
  readonly id: KnowledgeBaseId
  /** Display name; falls back to the id when the deployment names no base. */
  readonly name: string
  readonly description?: string
}
```

## Provider

`dsh-kb-ima` lists bases and documents through bounded `POST` calls to `https://ima.qq.com/openapi/wiki/v1`, and reads note text through `/openapi/note/v1/get_doc_content`. Each call has a wall-time bound, a body-size bound, and a per-operation credential resolution through the [credentials](credentials.md) seam, then `~/.config/ima/client_id` and `api_key` when the seam has no value. The client id and key travel only as `ima-openapi-clientid` and `ima-openapi-apikey` to the configured host. Word originals, including their embedded images, and text, Markdown, and HTML originals are downloaded from an https URL on `ima.qq.com` or `myqcloud.com`, using the headers IMA returns and never the OpenAPI key. `uploadDocument` sends a file through `create_media`, a COS PUT, and `add_knowledge`. A missing id, a missing list array, or a non-zero business code fails loud. Connection fields absent from yml resolve through `$IMA_OPENAPI_BASE_URL` and the credential-reference names before the public host and `IMA_OPENAPI_CLIENTID` / `IMA_OPENAPI_APIKEY`.

## Documents

`listDocuments(baseId, query?)` reads one base's documents through the backend's keyword-filtered, page-bounded listing. The display title falls back to the backend's file name, then the id; the entry kind (`file`/`url`/`manual`) and lowercase file extension travel separately so clients label them in their own vocabulary. `readDocument(documentId, query?)` assembles one document's readable content — identity facts (title, summary, source URL for web entries) plus one page of ordered text blocks — so the client reader pages through long documents.

## Client surface

The gateway projects the definition onto the `knowledgeBase` Remote namespace: `list` returns the bases and `describe` the deployment console URL (null when unconfigured). The knowledge page (in `@deepseek-ai/dsh-client-ui-knowledge-base`) renders in the conversation area: the sidebar's knowledge entry row opens it, the left pane lists the bases, and the right pane shows the selected base's document browser, including document upload. The list can create a personal knowledge base. Its ask action starts a New Session whose composer names that base, and the composer `@` menu can insert the same base; the composer tool row keeps the bound base visible and opens that picker to change it. `search_knowledge`, registered by the IMA provider, searches only that base, `import_knowledge` imports one local file into it, `rename_knowledge` renames it, and `delete_knowledge` removes it after the user confirms. The … control on the right of a base name opens the same rename and delete.

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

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
