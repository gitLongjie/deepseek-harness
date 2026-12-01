---
description: "在 Harness 聊天中读取并分析 NextCore 查房报告。"
kind: "package-reference"
---

# NextCore 查房报告

[English](README.md) | 中文

## 概述

桌面版和 Web 配置内置 NextCore 连接器。本地 MCP 服务提供两个只读工具，用于查找查房报告和读取内容以供分析。NextCore 按账号的组织范围返回数据。

## 目录

- [连接账号](#connect-an-account)
- [在聊天中使用](#use-in-chat)
- [模型体验](#model-experience)
- [已知限制](#known-limitations-and-deferred-work)

<a id="connect-an-account"></a>
## 连接账号

在聊天输入框或设置中选择**连接器**。点击 NextCore 卡片上的**连接**，填写账号和密码。宿主默认使用 `https://robot.qijiezn.cn/api`，部署方可以在宿主上设置 `NEXTCORE_REPORTS_URL` 切换网关。网关需包含 `crates/api-gateway/src/routes/reports.rs` 中的报告会话校验。

宿主把访问令牌、网关地址和有效期写入当前 profile 的[凭据记录](../../credentials/credentials-local/README.zh.md)。表单只在登录时发送密码。令牌过期或宿主切换网关后，需要重新登录。选择**断开连接**可清除本地授权。每个 profile 由宿主所有者管理一条连接。使用平台管理员账号时可通过 `NEXTCORE_REPORTS_ORG_ID` 指定组织。组织账号始终使用令牌里的组织范围。

Headless profile 可以显式挂载连接器和凭据服务。它使用配置中的网关及启动环境或凭据存储中的 `NEXTCORE_REPORTS_TOKEN`。交互式 profile 使用连接广场中配置的账号。

<a id="use-in-chat"></a>
## 在聊天中使用

可以问“找出最近一份查房报告，整理待随访事项”，或“对比这位患者最近两次查房报告，附上两个报告 ID”。列表支持分页，并可按患者姓名、流程状态和机器人 ID 筛选。详情会标明 NextCore 返回的是生成后的正文、结构化小结，还是暂无内容。

<a id="model-experience"></a>
## 模型体验

启用后，profile 通过进程内 MCP 连接发现 `mcp__nextcore__reports_list` 和 `mcp__nextcore__report_get`。本地 MCP 服务调用 NextCore 的认证 REST 接口。报告内容会进入会话历史和所选模型的上下文。请使用获准处理报告数据的 profile 和模型。详情提供正文或结构化小结，省略单独的患者档案和原始就诊上下文。

<a id="known-limitations-and-deferred-work"></a>
## 已知限制

工具支持读取查房报告。每次请求默认限时 15 秒、响应大小上限 256 KiB，可通过 `timeoutMs` 和 `maxResponseBytes` 调整。

## 开发备注

<details>
<summary>维护上下文</summary>

无。

</details>
