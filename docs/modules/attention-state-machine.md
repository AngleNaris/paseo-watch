<!-- starcode:context-document
{"schemaVersion":1,"id":"attention-state-machine","title":"事件收集、待关注状态机与持久化契约","applicability":{"modules":["attention","monitor","store","remote-hosts"],"paths":["plugin/index.server.ts","plugin/server/attention.ts","plugin/server/monitor.ts","plugin/server/store.ts","plugin/server/observation.ts","plugin/server/questions.ts","plugin/server/activity.ts","plugin/server/atomic-file.ts","plugin/server/network.ts","plugin/server/remote-hosts.ts","plugin/shared/contracts.ts","plugin/shared/questions.ts","plugin/shared/network.ts"]},"dependsOn":["paseo-watch-overview"],"sections":[{"id":"invariants","title":"状态机不变量与防风暴全局约束","global":true},{"id":"lifecycle-and-states","title":"事件收集与待关注状态流转","global":false},{"id":"auto-convergence","title":"非阻塞回合完成自动收敛规则","global":false},{"id":"persistence-and-limits","title":"原子持久化、Schema 与容量上限","global":false}]}
-->
<!-- starcode:section invariants -->
# 状态机不变量与防风暴全局约束

1. **严格零消耗采集**：本机通过 Paseo 生命周期钩子（`agent.turn.before`、`agent.turn.after`、`agent.permission.before`、`agent.permission.after`、`agent.archive.after`）与 5 秒周期对账收集事件；远端主机通过 `RemoteHostWatcher` 同步与退避恢复采集，全过程不调用 LLM。
2. **钩子串行与对象过滤**：同一本机 Agent 的钩子处理通过 `ordered(agent.id, ...)` 串行化；后台 Agent、观星 Bot 自身（`metadata["paseoWatch.role"] === "duty-bot"` 或 `botAgentId`）以及未开启 `includeSubagents` 且未被 `botTargets` 追踪的子代理默认不进入队列。
3. **阻塞与非阻塞严格分界**：
   - **阻塞类事件**：`category === "permission"`，以及携带实时 `permission` 对象（含未解决 `requestId`）的交互式 `category === "question"`。阻塞类事件永不因新回合开始、自动转发收敛或 `completedAutoArchiveMinutes` 超时被清除，仅在对应 `requestId` 实际处理或消失时归档。
   - **非阻塞类事件**：`completed`、`failed` 与无 `permission` 对象的纯文本启发式 `question`。可在原对话继续、被新回合替代或满足收敛规则时自动归档。
4. **防风暴与背压底线**：
   - 所有 SDK 只读探测必须经 `guardedRead()` 合并并发请求并设置超时；超时后的 slot 保留 `60s` 宽限期拒绝重复冲击，避免卡死守护进程。
   - 远端同步受并发信号量（全局 `NetworkBudget(4)`、辅助发现 `NetworkBudget(2)`、单主机 `NetworkBudget(1, 8, 35_000)`）与指数退避保护（`hosts.list` 5s–40s，单主机核心/辅助 15s–60s，连续超时或连接关闭自动回收缓存客户端并支持 `apiFor()` 半开探测）。
   - `watch.events` 订阅流合并队列中连续的 `counts` 与 `snapshot_stale` 帧；单客户端积压超过 128 项、1 MiB 或单次推送超过 5 秒时主动断开慢消费者。
5. **写入原子性与失败不静默**：磁盘写入通过临时文件 + `replaceAtomicFile()` 原子替换完成（Windows 下针对 `EPERM`/`EBUSY`/`EACCES` 最多同步重试 3 次，等待 `8ms / 16ms / 24ms`）；设置类关键写入（如模型池与人格覆盖）必须传 `requirePersistence = true`，落盘失败时先报错抛回，不得先改内存或对外广播。

<!-- starcode:section lifecycle-and-states -->
# 事件收集与待关注状态流转

## 事件分类与双态模型

事件不设 `acked` / `snoozed` 独立枚举，采用 `category`（`completed | question | permission | failed`）与双态布尔 `handled` 配合说明字段表达生命周期（见 `plugin/shared/contracts.ts` 与 `plugin/server/store.ts`）：

- **待处理（`handled: false`）**：展示于「待处理」主视图，计入未读数与顶栏状态计数；可附 `forwardDelivered`、`forwardDispatchId`、`proposalDispatchId`、`manuallyReopened` 等内部追踪标记。
- **已处理 / 已归档（`handled: true`）**：记录 `handledAt` 与 `handledNote`（如 `已手动处理`、`已发送回复`、`已回答问题`、`权限已批准`、`权限已拒绝`、`已自动转交 Bot`、`已转交 Bot 回传`、`已在原对话继续`、`对话正在运行`、`已被新回合替代`、`已在原对话查看`、`已完成自动归档`、`对话已归档`），并自动清理已失效的 `permission.botProposal`。
- **手动重新打开（`store.mark(id, false, ...)`）**：清空 `handledAt` / `handledNote` 并打上 `manuallyReopened: true`，防止后续对账批处理将其再次静默归档。
- **清理已处理（`watch.clear-handled`）**：仅移除 `handled === true` 条目（可按 `serverId` 限定主机）。

## 生命周期钩子与周期对账

- **`agent.turn.before`**：写入 `running` 观测游标；通知 `store.noteTargetTurnStarted()` 绑定 Bot 派发后的首回合（或识别人工接管并解除追踪）；将同 Agent 未处理的非阻塞 `completed | question | failed` 标记为「已在原对话继续」。
- **`agent.turn.after`**：
  - `canceled`：更新排队标记与 `idle` 游标。
  - `completed` 且存在未决提问权限：优先记录交互式 `question` 事件。
  - `failed`：标记派发阶段为 `failed` 并记录 `failed` 事件。
  - `completed`：回拉最近 1 个完整回合时间线（`2500ms` 超时）；若时间线尚未落齐则记录 `pendingCompletion: true` 交由对账补采；否则解析 `assistant_message`、`fanframe-rich-message` 及提问工具生成 `question` 或 `completed` 事件。
- **`agent.permission.before` / `after`**：
  - 观星 Bot 自身触发权限请求时，自动放行已校验的 `watch_*` 工具，拒绝阻塞性非异步派发工具，其余交回人工审批。
  - 普通 Agent 经 `permissionAttention()`（`plugin/server/questions.ts` 与 `plugin/shared/questions.ts`）识别提问或权限请求；仅允许 `detail.type` 为空、`plain_text` 或 `unknown` 且符合提问契约的请求走提问路径，阻止普通工具借 `questions` 参数绕过权限审批。
  - `agent.permission.after` 回写最终 `decision`，唤醒 `awaitResolution()`（`10s` 超时）并更新追踪目标的阻塞态。
- **`agent.archive.after`**：将该 Agent 未处理本地事件标为「对话已归档」，解除追踪并发出 `snapshot_stale`。
- **5 秒周期对账（`index.server.ts`、`Monitor.reconcile`、`RemoteHostWatcher.syncAll`）**：
  - 使用 `cursorsAtStart` 防止对账期间到达的新钩子被旧快照覆盖；通过 `runningConversationIds()` 计算含子任务传递在内的运行态。
  - 首次观测到历史 `requiresAttention` 时只建静默基线，不制造启动风暴；已归档会话、消失的 `requestId`、已恢复运行的会话以及超过 `90s` 且不再 `requiresAttention` 的 `completed` 自动收敛。

## 去重键与幂等投递

- **事件去重键 `attentionKey`（`plugin/server/attention.ts`）**：含 `permission.requestId` 时为 `perm:<requestId>`；否则为 `turn:<turnId || sha256(detail || summary)>:<category>`。
- **原生请求**用主机、代理和请求 ID 定位。远端活动列表一返回就建卡，不等工作区查询。列表缺项时按代理复查，每轮轮询最多四个代理。读取失败保留卡片。先前因快照缺项而销掉的同一请求再次出现时，恢复原卡和投递记录。题目补全只更新卡片。已回答、已忽略或对话已关闭的请求不会自动重开。
- **回合事件**仍由观测游标 `lastHandledEventKey` 跨历史裁剪去重。原生提问和审批的回传保留派发追踪，供最终结果继续回传。
- **回合身份对齐（`plugin/server/observation.ts`）**：`completionIdentity()` 联合 `generation`、`completedTurnId`、`completedAttentionTimestamp` 与输出签名消除钩子与快照双重上报；缺少 `turnId` 时按 `watch-attention:*` / `watch-output:*` / `watch-run:*` 稳定合成。
- **转发去重**使用 `autoForwardedStates`、`event.forwardDelivered`、同一请求共享的投递任务和稳定的 `messageId`。投递前将 `pendingForward` 和正文一起保存。每 5 秒检查待投递项，失败后至少等 15 秒再尝试。回执不明时先查原 Bot 的发送记录和时间线，历史不完整时继续等待，避免重复通知。

<!-- starcode:section auto-convergence -->
# 非阻塞回合完成自动收敛规则

为避免已交由观星 Bot 消化或回调汇报的普通「回合完成」卡片持续堆积在「待处理」队列中，系统在多条路径统一执行自动收敛（`v0.1.9` 完成闭环加固）：

1. **转发即时收敛（`plugin/server/bot.ts`）**：
   - `DutyBot.forwardReplyToBot()` 成功将消息送达观星 Bot 并持久化转发记录后，只要 `payload.category === "completed"` 且携带 `eventId`，**无论是否开启全局 `autoForwardToBot`**，均立即调用 `store.mark(eventId, true, note)`：
     - 自动转发路径记为 `已自动转交 Bot`（`forwardedCompletionNote`）；
     - 观星 Bot 派发目标的完成回调记为 `已转交 Bot 回传`（`forwardedCallbackCompletionNote`）。
   - 阻塞类事件（`permission`、`question`）及 `failed` 事件不会因已转发而自动关闭，仍保留在「待处理」供人工确认或处理。
2. **全路径批量收敛（`Store.archiveForwardedCompletions`）**：
   - 在配置应用（`index.server.ts`）、本机对账（`Monitor.reconcile`）与远端同步（`RemoteHostWatcher.runSyncPass`）中无条件执行（不再受 `autoForwardToBot` 开关门控），单次原子提交归档所有满足 `!handled && !manuallyReopened && category === "completed" && (forwardDelivered || wasForwarded(...))` 的历史卡片，并依据 `forwardDispatchId` 区分回传说明文案。
3. **人工重开保护与快照无 `turnId` 防复发**：
   - 用户手动将已收敛卡片重新标为未处理时，`manuallyReopened: true` 会阻止批量对账再次将其自动归档。
   - 后续轮询快照若丢失 `turnId`，`recordAttention()` 会识别最近一条同 Agent、同内容且备注满足 `isForwardedCompletionNote()` 的已归档事件并继承其 `turnId`，避免同一次完成被重新创建为未处理卡片。
4. **界面可见性**：已自动收敛的卡片归入「全部 / 完成」视图，`EventCard` 对已归档且 `forwardDelivered === true` 的卡片仍保留「已转交 Bot」标记，方便回溯。

<!-- starcode:section persistence-and-limits -->
# 原子持久化、Schema 与容量上限

## 文件位置与损坏恢复

- **权威路径**：`<PASEO_HOME>/plugin-data/paseo-watch/state.json`（优先读取环境变量 `PASEO_HOME`，否则回退用户主目录下的 `.paseo`；插件目录名由 `PASEO_PLUGIN_ID` 清洗生成）。
- **旧版自动迁移**：若新路径不存在且旧路径 `<PASEO_HOME>/paseo-watch-state.json` 存在，启动时以 `0o700` 创建目录并复制迁移。
- **损坏兜底**：启动同步解析并经 Zod 校验；文件损坏时记录 `storageError`、将损坏文件重命名为 `state.json.corrupt.<timestamp>.bak`，并以干净初始状态继续运行，避免插件崩溃循环。
- **观测游标节流落盘**：`saveObservation` / `finishObservation` 不递增 `seq`，采用 `100ms` unref 定时器防抖落盘（60 秒内相同游标不重复写盘，首次主机观测、脏状态或间隔满 30 秒同步刷盘，`dispose()` 时兜底落盘）。

## 核心持久化字段与上限

| 字段 | 说明 | 硬上限 / 过期策略 |
|---|---|---|
| `seq` / `journal` | 单调事件序号与 `sinceSeq` 断线补发日志 | 最多 512 帧（合并连续 `snapshot_stale`） |
| `events` | 待关注与已处理事件列表 | 历史容量由 `settings.maxEvents` 控制，默认 120。未决原生请求和待投递正文豁免裁剪。已完成事件默认 30 分钟归档，待投递时保留 |
| `closedRequests` | 明确销项的主机、代理、请求 ID 和是否已解决 | 最近 2048 条，清空已处理列表后仍有效 |
| `autoForwardedStates` | 已转发去重索引 | 最多 200 键 |
| `monitorCursors` / `monitorHosts` | 每 Agent 观测游标与主机活跃时间戳 | 游标上限 10,000 条 / 30 天 TTL（活跃派发豁免）；主机记录上限 128（`local` 置顶） |
| `botTargets` / `persistedRecentDispatches` | 活跃异步派发追踪与近期结束派发历史 | 活跃上限 200（终态/停滞 24 小时 TTL）；近期结束历史上限 20 条 |
| `botAgentId` / `botWorkspaceId` / `botConfig` / `sessionConfig` / `botConfigBase` | 观星 Bot 会话标识与配置基线 | 随 `bot_status` 同步 |
| `botPersonaOverride` / `botPersonaBase` | 面板独立人格覆盖值与宿主设置基线 | 写入覆盖值时启用 `requirePersistence: true` |
| `dispatchPool` | 派发模型池白名单（`"all"` 或规则数组，默认 `[]`） | `saveDispatchPool()` 启用 `requirePersistence: true` |
| `memories` | 持久化长期记忆（含 `preference / project / goal / host / rule / note`） | 上限 80 条；`key <= 80`、`content <= 1000`、`scope <= 120` 字符 |
| `nextPatrol` | 单槽定时巡检预约（`setAt`、`dueAt`、`reason?`） | 延迟范围 `15s..24h`（86,400 秒） |
| `receiptOutbox` / `failedReceipts` | 异步派发回执待发队列与失败留痕 | 各上限 128 条，最多重试 6 次（`1s..60s` 退避） |
| `botMessages` / `botHandoff` | 兼容旧消息流与 Bot 重建上下文交接摘要 | `botMessages` 上限 100 条 |
