---
description: "IMA 知识库服务提供者:通过有界 OpenAPI 调用,列出腾讯 IMA 账号暴露的库和文档,并读取笔记正文。"
kind: "package-reference"
---

# @deepseek-ai/dsh-kb-ima

[English](README.md) | 中文

## 概要

`dsh-kb-ima` 在腾讯 IMA 之上挂载 `ctx.knowledgeBase`。每次读取是一次发往 `https://ima.qq.com/openapi/wiki/v1` 的有界 `POST`,带墙钟时间上界、响应体大小上界与逐次凭据解析,轮换后的密钥无需重启即可到达下一次调用。笔记正文通过 `/openapi/note/v1/get_doc_content` 读取。Client ID 与 API Key 只作为请求头发给配置的主机。侧边栏知识分区经线面网关消费它。桌面 bundle 挂载本提供者,不再挂载 `dsh-kb-weknora`。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发注记](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

在侧边栏需要列出某个 IMA 账号知识库的宿主上挂载本插件。它注册 `ctx.knowledgeBase`。

```yaml
- id: kb-ima
  name: '@deepseek-ai/dsh-kb-ima'
```

### 最小配置

yml 中缺席的每个连接字段先经信任环境层解析,再到内置默认。`baseUrl` 回退 `$IMA_OPENAPI_BASE_URL`,再到 `https://ima.qq.com`。Client ID 引用回退 `$IMA_OPENAPI_CLIENTID_ENV`,再到 `IMA_OPENAPI_CLIENTID`。密钥引用回退 `$IMA_OPENAPI_APIKEY_ENV`,再到 `IMA_OPENAPI_APIKEY`。凭据接缝没有值时,提供者从 `credentialDir`(默认 `~/.config/ima`)读取 `client_id` 或 `api_key`。`webUiUrl` 只回退 `$IMA_OPENAPI_WEB_UI_URL`。两者都缺席时 `webUi()` 返回 null,页面不打开外部控制台,知识库通过 OpenAPI 读取。

### 会出什么问题

非法配置——非 http(s) 的 `baseUrl` 或 `webUiUrl`,或凭据语法之外的引用——在插件加载时失败。缺少 Client ID 或密钥会在第一次读取时以 `ImaKnowledgeBaseError` 失败,侧边栏在重试状态里展示该消息。运行期失败(HTTP 错误、IMA 业务码非 0、违反契约的响应)使用同一个错误。消息从不携带凭据。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部——点击展开</summary>

提供者扩展 `KnowledgeBase` 服务定义。`list` 翻页调用 `get_addable_knowledge_base_list`,列表为空时回退 `search_knowledge_base`,再由 `get_knowledge_base` 补描述。`listDocuments` 用 `get_knowledge_list` 遍历文件夹;侧边栏带关键词时改为 `search_knowledge`。`readDocument` 对媒体类型 11 加载笔记正文,并从 `ima.qq.com` 或 `myqcloud.com` 的 https 地址下载 Word（含内嵌图片）、文本、Markdown 和 HTML。其他媒体返回 https 来源地址和一段提示。`create` 经 `create_knowledge_base` 新建个人知识库。`uploadDocument` 经 `create_media`、一次不携带 OpenAPI 密钥的 COS PUT,以及 `add_knowledge` 上传文件。

| 文件 | 拥有 |
|---|---|
| `src/index.ts` | `ImaKnowledgeBase` 提供者:配置、有界传输、响应契约 |

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [知识库子系统](../../../docs/subsystems/knowledge-base.zh.md) — 列表类型与 `ctx.knowledgeBase` API。
- [`dsh-kb`](../kb/README.zh.md) — 本提供者挂载的契约。

-----

<a id="model-experience"></a>
## 模型体验

宿主提供 `tools` 时,提供者注册 `search_knowledge`、`import_knowledge`、`rename_knowledge` 和 `delete_knowledge`。`search_knowledge` 只检索传入的 `baseId`,并返回至多三段短摘录。`import_knowledge` 按绝对路径把本机文件导入同一个库。`rename_knowledge` 修改该库的显示名称。`delete_knowledge` 先询问用户,确认后才删除该库。

#### KV 缓存效应

无。本包既不组装也不发送提供者请求。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **部分格式仍是提示** — PDF、幻灯片、表格和单独的图片文件仍提示打开原文。其他主机上的下载地址不会被请求。
- **上传上限** — 超过响应体字节上限的文件,或不支持的扩展名,会被拒绝。
- **有界遍历** — 一次文档列表在 20 次翻页或 200 篇文档后停止,很大的库只显示树的前一段。

<a id="dev-note"></a>
### 开发注记

<details>
<summary>维护者工作上下文——点击展开</summary>

无。

</details>
