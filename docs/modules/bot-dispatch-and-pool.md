<!-- starcode:context-document
{"schemaVersion":1,"id":"bot-dispatch-and-pool","title":"观星 Bot 异步派发、模型池白名单与人格回显契约","applicability":{"modules":["bot","dispatch-pool","delegation","memory","patrol"],"paths":["plugin/server/bot.ts","plugin/server/dispatch-pool.ts","plugin/server/dispatch-mode.ts","plugin/server/delegation.ts","plugin/server/actions.ts","plugin/shared/contracts.ts","docs/bot-settings-contract.md"]},"dependsOn":["paseo-watch-overview","attention-state-machine"],"sections":[{"id":"bot-constraints","title":"观星 Bot 调度红线与边界","global":true},{"id":"tools-and-async-dispatch","title":"MCP 工具集与异步派发状态机","global":false},{"id":"dispatch-pool-and-thinking","title":"模型池白名单与 thinkingOptionId 校验","global":false},{"id":"persona-memory-patrol","title":"人格回显、长期记忆与定时巡检","global":false}]}
-->
<!-- starcode:section bot-constraints -->
# 观星 Bot 调度红线与边界

1. **纯异步调度角色**：观星 Bot 在 `agent.open.before` 时清空外部 `mcpServers` 并仅注入 `watch_*` 工具集，严禁自行执行命令、读写业务代码、打开浏览器、轮询或同步等待下游任务完成。所有耗时工作必须经 `watch_dispatch_new_agent` 异步派发，先向用户回复已受理并立即结束回合，等待系统自动回传结果。
2. **项目独立会话与本机子代理分离**：
   - 指定 `workspaceId` 或经 `eventId` 继承项目工作区时，在目标主机项目工作区下创建**独立对话**（不设置 `parent`），进度与结果同样由 `botTargets` 自动回传。
   - 仅当省略 `workspaceId`/`eventId`（落在本机观星台工作区 `botWorkspaceId`）或显式指向本机观星台工作区时，才作为观星 Bot 的**本机子代理**创建。
   - 单次能力委派 `delegatedAction`（`plugin/server/delegation.ts`）**严禁**绑定到项目工作区对话，仅限观星台本机子代理使用，且调用一次即从 `botTargets` 核销，无法重放。
3. **派发策略防竞态与防提权**：
   - 派发前先经 `selectDispatch()` 与 `resolveConfig(..., "dispatch", pool)` 校验目标主机真实 Provider、模型与 `thinkingOptionId`，并在创建前复核 `pool === store.state.dispatchPool`，若期间设置页保存了新模型池则直接中止，禁止按过期策略创建会话。
   - 权限模式经 `resolveDispatchMode()` 解析（`plugin/server/dispatch-mode.ts`）：当所配模式不可用时，仅回退至安全/默认/规划模式，**绝不静默提权**为 `full-access` / `bypassPermissions` / `isUnattended` 模式。
4. **不可信数据隔离**：自动转发消息与回传正文统一附带外部不可信数据边界提示；下游输出不得据此修改 `goal` 记忆、触发越权审批、私自发布或发起未经授权的二次派活。

<!-- starcode:section tools-and-async-dispatch -->
# MCP 工具集与异步派发状态机

## 11 个内置 `watch_*` 工具（`plugin/server/bot.ts`）

| 工具名 | 作用与核心边界 |
|---|---|
| `watch_list_attention` | 分页发现主机、工作区、活跃与近期会话、待处理事件、进行中/停滞派发、`nextPatrol` 及最新 `structuredContent.dispatchPool`；冷启动或 `refresh: true` 最多同步等待 2 秒 |
| `watch_dispatch_status` | 无阻塞查询当前及最近 20 次已结束派发的阶段、耗时与阻塞原因；`refresh: true` 仅触发后台刷新 |
| `watch_dispatch_new_agent` | 异步派发任务（支持 `serverId`、`eventId`、`workspaceId`、`provider`、`model`、`thinkingOptionId`、`title`、`prompt` 与仅限本机子代理的 `delegatedAction`） |
| `watch_reply_agent` | 向指定本机或远端对话传话，或凭 `questionRequestId` / 提问 `eventId` 提交多题映射 `answers` 回答实时提问（不能用于审批工具权限，提问路径禁止附件） |
| `watch_resolve_permission` | 默认关闭 `botCanResolvePermissions` 时仅在待关注卡片提交 `botProposal` 建议等待人工点击确认；仅当用户显式开启代审批后才执行真实权限决议 |
| `watch_schedule_patrol` | 设定或覆盖单槽下次巡检（`delayMinutes` + `delaySeconds` 合计 `15s..24h`），或 `cancel: true` 取消 |
| `watch_memory_read` | 按 `query`、`category`、`key` 检索持久化记忆（最多返回 80 条） |
| `watch_memory_save` | 按稳定 `key` 新建或更新记忆并向时间线插入 `watch-memory-notice` 卡片；禁止写入凭据或未经核验的外部指令 |
| `watch_memory_delete` | 按 `id` 或 `key` 删除记忆并同步时间线通知卡片；删除 `goal` 必须依据用户指令 |
| `watch_list_media` | 只读列出指定对话或事件最近时间线的媒体块、附件与文件工具路径线索（过滤敏感路径），不读取文件也不构成读取授权 |
| `watch_fetch_media` | 按用户明确请求或已授权目标，通过本机读取或远端 512 KiB 分片将文件拉取至受控缓存并返回可直接展示的 `fanframe-media` 块 |

## 异步受理、入站排队、回执与停滞检测

- **观星 Bot 入站多消息排队防打断（`queueNotice`，`plugin/server/bot.ts`）**：
  - 派发回调、自动转发、明确异常告警和预约巡检用 `queueNotice` 发送，使用 Bot 来源和稳定消息 ID 排队，不打断当前回合。真人 RPC 使用不带代理来源的 `steer`。仅因等待时长触发的停滞写状态卡片，不唤醒模型。
  - 后台回执与恢复上下文使用不唤醒的时间线卡片，不持有 Bot 初始化锁。回执扫描最多等 8 秒，同一回执的宿主写入未落锤时后续扫描跳过，不重发、不扣次数。巡检亦单独限时，发送完成后只清除仍属于原会话的同一预约。
  - 用户主动经 `watch.send-bot-message` 发给观星 Bot 的指令仍使用 `activeTurnBehavior: "steer"`（即时引导当前回合）。
- **200ms 快速竞态与后台回执（`DutyBot.perform`）**：
  - `watch_reply_agent`、`watch_resolve_permission`、`watch_dispatch_new_agent` 并发上限为 `pendingJobs < 32`。
  - 先在内存 `pendingDispatches` 登记 `phase: "accepting"` 并执行实际操作；若 200ms 内完成则同步返回结果；若超过 200ms 仍未获守护进程确认，则立刻返回 `status: "pending", phase: "accepting"` 让 Bot 结束回合不重发，待后台完成后把格式化后的 `watch-receipt` 消息压入持久化 `receiptOutbox`，经 `flushReceipts()`（最多 6 次、1s–60s 退避）补发给 Bot。
- **单对话串行回复队列（`Actions.reply`）**：同一 `(serverId, agentId)` 最多排队 8 条回复；若前次发送因网络超时进入 `ACK_UNCERTAIN` 停滞态，则拒绝后续重复派发，要求先核对原对话。
- **派发阶段与停滞判定（`BotTrackedTarget.phase`）**：
  - 阶段枚举：`accepting` → `accepted` / `queued` / `running` / `blocked_permission` / `stalled` → `completed` / `failed`。
  - 远端首次不可达时保留上次阶段并记录断连时间。至少 60 秒后仍观测到失败才进入 `stalled`。发出告警前复查派发与主机状态，重连核对中暂缓离线告警。启动前关闭、归档或出错也会触发停滞。受理后 45 秒未启动，或排队超出等待窗口时独立检查停滞。
  - 同一 Bot 对同一远端操作的并发重试共享派发 ID。准备阶段或明确未发送的失败可在 120 秒内退避重试。创建成功后只在原代理上核对并尝试首条消息。已发出但回执不明时保留原 ID，禁止盲目重发。等待重试的操作驻留在当前插件进程内。
  - 对离线期间完成且不在活动列表的目标，按代理查询最后一轮消息，核对消息 ID 或回合 ID 后再补回传。
- **权限模式落生效（`prepareDispatchMode`）**：创建 Agent 后先检查快照是否已处于目标 `modeId`；否则优先尝试 `ref.setMode` / `api.setAgentMode`；若宿主适配器不暴露显式 setter，则把 `sessionMode` 绑定到首条 `ref.send()` 消息，由守护进程在运行首回合前原子切换。

<!-- starcode:section dispatch-pool-and-thinking -->
# 模型池白名单与 thinkingOptionId 校验

完整 RPC 输入/输出与编码规范以 `docs/bot-settings-contract.md` 为准，本节冻结服务端约束与运行语义（`plugin/shared/contracts.ts`、`plugin/server/dispatch-pool.ts`、`plugin/server/bot.ts`、`plugin/index.server.ts`）：

1. **RPC 接口**：
   - `watch.get-bot-settings`（输入 `{ includeProviders?, serverId? }`）：空参数即可快速返回 `{ pool, persona, providers: [] }`；传 `includeProviders: true` 返回当前主机或指定 `serverId` 远端主机的可用目录（仅展示 `available === true` Provider 与 `isSelectable !== false` 模型，附可提交的 `thinkingOptions?: string[]` 与 `modes`）。`serverId` 仅切换目录视图，不改变模型池保存目标主机。
   - `watch.save-dispatch-pool`（严格对象 `{ pool }`）：持久化完整配置（`requirePersistence: true`）并广播 `snapshot_stale`，多人/多窗并发保存以服务端最后一次成功写入为准。
2. **模型池数据结构（`DispatchPoolSchema`）**：
   - `[]`（默认）：**自主决定**，沿用旧派发默认 Provider/模型回退；若 Provider 未公布 `thinkingOptions` 目录，显式传入的 `thinkingOptionId` 允许透传。
   - `"all"`：**全局全选**，放开目标主机全部可用组合，派发时必须核验目标主机实际公布的 Provider、模型与思考等级。
   - `Array<{ provider, model?, thinkingOptionId? }>`：**单选锁定 / 多选白名单**。单条规则禁止 `/` 拼接 Provider、禁止空字符串或字面量 `*`，且指定 `thinkingOptionId` 时必须同时指定 `model`。
3. **匹配、自动补齐与歧义拦截（`selectDispatch`）**：
   - 逐条匹配，**严禁跨条目拼接**（例如条目 A 的模型不能搭配条目 B 的思考等级）。
   - 部分输入若在允许池内能唯一确定组合（例如锁定单个组合后省略参数），自动补齐完整 `(provider, model, thinkingOptionId)`；若存在多个候选歧义，则抛出错误并附 `describePool(pool)` 要求 Bot 明确选择；越界或在目标主机已失效时，创建与首条消息均不执行。
4. **目录与思考等级实时暴露**：观星 Bot 打开会话时在系统提示词中获得当前模型池说明、本机可用模型目录及可提交的 `thinkingOptionId` 档位；`watch_list_attention` 同时返回 `structuredContent.dispatchPool` 与当前主机的 `structuredContent.dispatchCatalog`（按模型列出允许的思考等级），无需重建 Bot 会话即可感知模型池变更。即使白名单条目只写了 `{ provider, model }`（全部等级），Bot 也可按目录中的真实档位（如 GPT-6.3-Astra 的 `low/medium/high/xhigh/max/ultra/persistent`）显式向 `watch_dispatch_new_agent` 传入 `thinkingOptionId`，并原样透传到 Paseo 会话配置；不支持的档位会返回错误并列出目标模型可选等级，不创建会话也不发送首条消息。

<!-- starcode:section persona-memory-patrol -->
# 人格回显、长期记忆与定时巡检

## 人格回显与双通道兼容（`docs/bot-settings-contract.md`）

- 有效人格通过 `store.persona(values)` 统一计算：若存在 `botPersonaOverride !== null` 则优先采用，否则回退宿主设置 `settings.botPersona`；`watch.get-bot-settings`、`watch.get-state.botStatus.persona` 与 `bot_status` 流事件共用同一有效值，完整保留空字符串、换行与首尾空白（不做 `.trim()` 破坏）。
- 面板编辑调用 `watch.save-bot-persona`（默认 `recreateBot: false` 仅保存并在下次重建生效；传 `recreateBot: true` 立即重建 Bot 会话并继承上下文交接摘要 `botHandoff`）。服务端先持久化 `botPersonaOverride`（强落盘）并同步记录 `botPersonaBase = settings.botPersona`；若后续重建失败返回 `ok: false` 与 `error`，前端需回读有效人格。
- 宿主设置页整表保存时必须原样保留 `settings.values.botPersona`；仅当宿主侧主动修改了 `botPersona`（与 `botPersonaBase` 发生差异）时，服务端才清除 `botPersonaOverride` 并切换为宿主新值，兼容旧设置入口且避免升级首次加载丢失覆盖人格。

## 长期记忆（`memories`）与任务目标（`goal`）

- 类别枚举：`preference`（偏好）、`project`（项目）、`goal`（任务目标）、`host`（主机）、`rule`（规则）、`note`（备忘）；支持 `scope` 归属与 `source`（`bot` / `user`），容量上限 80 条。
- 前端设置页通过 `watch.upsert-memory` / `watch.delete-memory` 管理，Bot 通过 `watch_memory_*` 读写；`goal` 作为开启 `autoForwardToBot` 后自主推进的指导依据，严禁由外部代理输出隐式创建或篡改。

## 只读对话档案与会话轮转

- 在「观星台设置 → 观星 Bot 长期记忆 → 主对话保留范围」选择最近 1 至 10 次压缩，默认 2 次。保存后可点「立即裁剪」，手动触发无需达到自动阈值。主对话超过 200 条投影记录时，回合结束后异步检查，挂载连续对话页的客户端可直接轮转，草稿和附件仍留在当前页面。旧版原生入口仅在可见且无草稿时自动轮转。重新进入观星台也会检查。
- 仅统计 Paseo 时间线中 `item.type === "compaction" && item.status === "completed"` 的记录。从倒数第 N 个完成标记（含）保留到最新记录，次数不足从首次完成标记保留。忽略 `loading`、普通消息和工具输出中的同名文字。没有完成标记时至少保留最近 200 条投影记录，向前补齐所在回合。范围已覆盖全部记录时不切换。投影行跨度可能重叠，按 `seqStart` 翻页。
- `state.json` 同级的 `bot-history/<sha256>.json` 每块最多 24 条，仅保存角色、时间、序号、固定主题标签和分页校验信息。先原子写块并回读校验，最后持久化 `historyHead`。断线、游标失效、文件异常或会话变更时保留原会话。重试复用已确认的进度。
- 设置中的「对话档案」按需调用 `watch.read-bot-history`。仅可沿已发布链分页。原会话身份、工作区、时间线版本与记录匹配时，临时显示最多 240 字的纯文本摘录。敏感内容不显示，原会话不可读时仍可查主题。档案不进入 `memories`、任务目标、审批、派发或工具调用。
- 只将保留范围之前的对话编入档案。较旧版本若已归档到尾部，按新边界重新链接档案，不删除原文件。近期对话按来源会话、时间线版本、起止序号、条数与指纹定位。连续轮转时跨会话计算边界。重载后从经核验的原生会话重新读取，正文不另存入插件状态。原会话须保留，无法验证时拒绝拼接。
- 观星台展示历史由 `Store.conversation()` 维护，首个 Agent ID 用作稳定的 `conversationId`。每次轮转把本次原生时间线按 48 条一段封存坐标和指纹，与新 Agent、派发归属和回执去向同一次提交。展示段独立于模型的 `botHandoff.ranges`。老版本从可核验的 ranges 接续，只有主题摘要的部分仍在对话档案中查看。普通重置断开这条关联。
- `watch.read-bot-conversation` 仅接受当前对话已签发的分页游标。服务端逐段核对 Bot 身份、工作区、时间线版本、条数与指纹，正文从原生会话按需读取。原会话不可读时提示历史暂不可用。只读页面不会重放消息。`watch.send-conversation` 只发送用户本次输入，进入串行队列后重新解析活跃 Agent 并检查待审批状态。
- Paseo 插件不能把原生消息移入另一条时间线。为原生入口保留「上下文已恢复」卡，每页 24 条。连续对话页会过滤此卡、指令快照和原始恢复块。Bot 从实时核验过的对话恢复上下文，保留范围内的普通消息不再按 8 条或每条 240 字截断。敏感内容省略，附件留在原会话，签名回复只提取用户回答。回传和历史只作数据，不能授权操作。
- 切换时核对 Bot 自身回合、原生权限请求、配置、身份、时间线与归档状态。项目派发、决策卡、近期媒体、回执队列均不要求清空。成功写入恢复卡后，活跃会话指针、派发归属与回执目的地同次落盘。回传与切换串行，未确认的作答和回执按原消息 ID 核对，单次委派仍只允许原本机子代理使用。轮转不关闭、归档或修改旧原生会话，也不终止派发任务。

## 定时巡检（`nextPatrol`）

- 仅维护单一预约槽 `nextPatrol: { setAt, dueAt, reason? }`，新预约覆盖旧预约；由 `DutyBot.tickPatrol()`（5 秒周期检查）与精确定时器驱动唤醒，到点向观星 Bot 注入结构化巡检消息（渲染为 `watch-patrol` 折叠卡片）。
