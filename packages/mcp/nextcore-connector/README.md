---
description: "Read and analyze NextCore ward-round reports in a Harness chat."
kind: "package-reference"
---

# NextCore reports

English | [中文](README.zh.md)

## Summary

The Desktop and Web profiles include the NextCore connector. Its local MCP server provides two read-only tools to find ward-round reports and read their contents for analysis. NextCore applies the account's organization scope.

## Table of Contents

- [Connect an account](#connect-an-account)
- [Use in chat](#use-in-chat)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

<a id="connect-an-account"></a>
## Connect an account

Select **Connectors** in the chat composer or Settings. Choose **Connect** on the NextCore card and enter your NextCore account and password. The host uses `https://robot.qijiezn.cn/api` by default. Deployments can set `NEXTCORE_REPORTS_URL` on the host to use another gateway. The gateway must include the report session check in `crates/api-gateway/src/routes/reports.rs`.

The Host keeps the access token in the active profile's [credential store](../../credentials/credentials-local/README.md) record, together with the gateway URL and expiry. The form sends the password only for sign-in. Sign in again when the token expires or the host switches gateways. Select **Disconnect** to clear the stored grant. A profile has one connection managed by its owner. For a platform administrator, set `NEXTCORE_REPORTS_ORG_ID` to select an organization. An organization account always uses the scope of its own token.

A headless profile can mount the connector and its credentials provider explicitly. It uses its configured gateway and `NEXTCORE_REPORTS_TOKEN` from the launch environment or credential store. The interactive profile uses the account configured in the connector directory.

<a id="use-in-chat"></a>
## Use in chat

Ask “Find the latest ward-round report and summarize its follow-up items,” or “Compare the two most recent ward-round reports for this patient and cite both report IDs.” The list supports pagination, patient-name filtering, workflow status, and robot ID. The detail result indicates whether NextCore returned a generated report, a structured summary, or neither.

<a id="model-experience"></a>
## Model Experience

The enabled profile discovers `mcp__nextcore__reports_list` and `mcp__nextcore__report_get` through an in-process MCP connection. The local MCP server calls NextCore's authenticated REST endpoints. Report content enters the session history and the configured model's context. Use a profile and model authorized to process the report data. The detail tool provides the generated report or summary and excludes the separate patient profile and raw encounter context.

<a id="known-limitations-and-deferred-work"></a>
## Known Limitations and Deferred Work

The tools read ward-round reports. Each request defaults to a 15-second deadline and a 256 KiB response limit, configurable through `timeoutMs` and `maxResponseBytes`.

## Dev Note

<details>
<summary>Working context for maintainers</summary>

None.

</details>
