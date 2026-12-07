---
description: "The IMA knowledge-base Service Provider: lists bases and documents a Tencent IMA account exposes, and reads note text, through bounded OpenAPI calls."
kind: "package-reference"
---

# @deepseek-ai/dsh-kb-ima

English | [中文](README.zh.md)

## Summary

`dsh-kb-ima` mounts `ctx.knowledgeBase` over Tencent IMA. Each read is a bounded `POST` to `https://ima.qq.com/openapi/wiki/v1`, with a wall-time bound, a body-size bound, and a per-operation credential resolution, so a rotated key reaches the next call without a restart. Note text is read through `/openapi/note/v1/get_doc_content`. The client id and API key are sent only as headers to the configured host. The sidebar knowledge section is the consumer, through the wire gateway. The desktop bundle mounts this provider instead of `dsh-kb-weknora`.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Mount the plugin on a host whose sidebar should list an IMA account's knowledge bases. It registers `ctx.knowledgeBase`.

```yaml
- id: kb-ima
  name: '@deepseek-ai/dsh-kb-ima'
```

### Minimal configuration

Every connection field absent from yml resolves through the trusted environment layer before its built-in default. `baseUrl` falls back to `$IMA_OPENAPI_BASE_URL`, then `https://ima.qq.com`. The client-id reference falls back to `$IMA_OPENAPI_CLIENTID_ENV`, then `IMA_OPENAPI_CLIENTID`. The key reference falls back to `$IMA_OPENAPI_APIKEY_ENV`, then `IMA_OPENAPI_APIKEY`. When the credential seam has no value for a reference, the provider reads `client_id` or `api_key` from `credentialDir` (`~/.config/ima` by default). `webUiUrl` falls back to `$IMA_OPENAPI_WEB_UI_URL` only. With neither set, `webUi()` returns null, so the page does not open an external console and reads bases through the OpenAPI.

### What can go wrong

Invalid configuration — a non-http(s) `baseUrl` or `webUiUrl`, a reference outside the credential grammar — fails at plugin load. A missing client id or key fails on the first read with `ImaKnowledgeBaseError`, and the sidebar renders that message in its retry state. Runtime failures (HTTP error, non-zero IMA business code, contract-violating payload) use the same error. Messages never carry the credential.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The provider extends the `KnowledgeBase` Service Definition. `list` pages `get_addable_knowledge_base_list`, and falls back to `search_knowledge_base` when that list is empty, then fills descriptions from `get_knowledge_base`. `listDocuments` walks folders with `get_knowledge_list`, or calls `search_knowledge` when the sidebar sends a keyword. `readDocument` loads note text for media type 11, and downloads Word, including its embedded images, plus text, Markdown, and HTML from an https URL on `ima.qq.com` or `myqcloud.com`. Other media return their https source URL and a notice. `create` makes a personal knowledge base through `create_knowledge_base`. `uploadDocument` sends a file through `create_media`, a COS PUT that does not receive the OpenAPI key, and `add_knowledge`.

| File | Owns |
|---|---|
| `src/index.ts` | The `ImaKnowledgeBase` provider: config, bounded transport, envelope contract |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Knowledge-base subsystem](../../../docs/subsystems/knowledge-base.md) — the listing types and `ctx.knowledgeBase` API.
- [`dsh-kb`](../kb/README.md) — the contract this provider mounts.

-----

<a id="model-experience"></a>
## Model Experience

When the host provides `tools`, the provider registers `search_knowledge`, `import_knowledge`, `rename_knowledge`, and `delete_knowledge`. `search_knowledge` searches only the `baseId` it is given and returns up to three short excerpts. `import_knowledge` uploads one local file, named by its absolute path, into that same base. `rename_knowledge` changes that base's display name. `delete_knowledge` asks the user and deletes that base only after they confirm.

#### KV Cache effect

None; this package neither assembles nor sends a provider request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Some formats stay a notice** — PDF, slides, spreadsheets, and standalone image files still tell the reader to open the original. A download URL on any other host is not fetched.
- **Upload cap** — a file larger than the response byte cap, or an unsupported extension, is refused.
- **Bounded walks** — one document listing stops after 20 paged calls or 200 documents, so a very large base shows a prefix of its tree.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
