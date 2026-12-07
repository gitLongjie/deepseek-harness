# Agent Note: The preset roster gains a membership read a Host row may call during its own activation

Status: implemented

English | [中文](2026-12-05-preset-roster-membership-read-during-host-activation.zh.md)

## Problem

A desktop launch with a published expert could hang forever in the `tree` boot stage: the process stayed up with no window, no error, and — the boot watchdog being disabled for the dev executable — no diagnostic line after `startup stage tree`. The deadlock chain: `expert-publish` restores saved experts inside its own activation (`loadPublishedExperts`), and its membership check went through `AgentPresetRegistry.list()`. `list()` audits every definition, and the audit of a mounted tree with rows still waiting for a Host service awaits `loader.await()` — the settlement of the whole Host tree. A row's activation is part of that settlement, so the two waits referenced each other: the loader could not settle until `expert-publish` finished, and `expert-publish` waited on the loader.

The hang was data- and order-dependent. With no published experts the restore returned early and never reached `list()`; the first published card (2026-11-27) booted across every launch that followed it by timing luck; the second card (2026-12-04) landed in the audit's pending window, and the next cold launch (2026-12-05) stalled, with a boot-probe harness reproducing the hang on demand. `diagnostic()`'s JSDoc already required callers not to run inside a Host row's activation; nothing enforced it, and this path violated it invisibly.

## Decision

`AgentPresetRegistry` gains `has(id)`: roster membership read straight from the definitions map, no audit, no settlement wait. `expert-publish` answers `hasId` through it, so the boot-time restore never reaches `diagnostic()`. The auditing readers (`list`, `resolve`, `retain`, `compositionInventory`) keep the settlement wait — it is what tells a still-activating row from a genuinely missing service for post-boot callers such as the expert page and the settings surfaces.

## Alternatives considered

**Defer the restore until after activation** (`void loadPublishedExperts(...)` instead of `await`). The deadlock disappears for this caller only by scheduling luck: the restore would still call `list()` while the tree is unsettled, and the next in-activation caller of an auditing reader re-introduces the circular wait.

**Make `diagnostic()` skip its settlement wait during boot.** The registry cannot tell which row is calling; the wait is exactly what makes the pending-versus-missing distinction honest for remote readers. Narrowing it would trade the startup deadlock for silently reporting still-activating rows as broken.

## Consequences

Boot-time expert restore and the runtime `publish_expert` tool both answer membership without touching mounted-tree audits; a cold launch with published experts settles like one without them. `has()` returns true for definitions that are still activating, which is the membership answer `hasId` always meant. The auditing readers remain callable only outside a Host row's activation, per their documented contract.
