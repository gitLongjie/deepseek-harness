# Agent Note: preset 花名册新增可在 Host 行自身激活期间调用的成员读取

Status: implemented

[English](2026-12-05-preset-roster-membership-read-during-host-activation.md) | 中文

## 问题

存在已发布专家时，桌面启动可能永远卡在 `tree` 阶段：进程存活但没有窗口、没有报错，而且 dev 可执行文件禁用了启动看门狗，`startup stage tree` 之后没有任何诊断输出。死锁链路：`expert-publish` 在自身激活内恢复已保存的专家（`loadPublishedExperts`），其成员检查走的是 `AgentPresetRegistry.list()`。`list()` 审计每个定义，而对挂载树的审计在发现仍有行等待 Host 服务时，会 `await loader.await()`——等待整个 Host 树结算。行的激活本身就是结算的一部分，于是两个等待互相引用：loader 在 `expert-publish` 结束前无法结算，而 `expert-publish` 又在等 loader。

挂起与数据和启动顺序相关。没有已发布专家时，恢复提前返回，根本不会走到 `list()`；第一张已发布卡片（2026-11-27）靠启动时序运气度过了之后的每次启动；第二张卡片（2026-12-04）落进了审计的 pending 窗口，下一次冷启动（2026-12-05）就卡死，启动探针也能按需复现该挂起。`diagnostic()` 的 JSDoc 早已要求调用方不得在 Host 行激活内运行；没有任何机制强制它，而这条路径在无人察觉的情况下违反了它。

## 决策

`AgentPresetRegistry` 新增 `has(id)`：直接从 definitions 映射读取花名册成员关系，不审计、不等待结算。`expert-publish` 的 `hasId` 改经它回答，启动期恢复不再触达 `diagnostic()`。带审计的读取（`list`、`resolve`、`retain`、`compositionInventory`）保留结算等待——对专家页、设置页等启动后的调用方而言，正是这个等待把"行还在激活"和"服务确实缺失"区分开。

## 已考虑的替代方案

**把恢复推迟到激活之后**（用 `void loadPublishedExperts(...)` 而不是 `await`）。这个调用方的死锁消失只是调度运气：恢复仍会在树未结算时调用 `list()`，下一个在激活内调用带审计读取方的代码会重新引入循环等待。

**让 `diagnostic()` 在启动期跳过结算等待。** 注册表无法分辨调用者是哪一行；这个等待正是远端读取方区分 pending 与缺失的依据。收窄它会用启动死锁换来把仍在激活的行静默报成 broken。

## 后果

启动期专家恢复和运行时 `publish_expert` 工具都只回答成员关系，不再触碰挂载树审计；带已发布专家的冷启动与没有它们的冷启动一样正常结算。`has()` 对仍在激活的定义返回 true，这正是 `hasId` 一直想要的成员答案。带审计的读取仍然只能在 Host 行激活之外调用，与它们的既定契约一致。
