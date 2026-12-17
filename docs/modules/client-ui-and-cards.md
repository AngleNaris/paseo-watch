<!-- starcode:context-document
{"schemaVersion":1,"id":"client-ui-and-cards","title":"前端面板、设置页重构、桌面顶栏与 7 类卡片渲染契约","applicability":{"modules":["client","settings-ui","timeline-cards","web-top-tabs","android-companion"],"paths":["plugin/index.client.tsx","plugin/client/**","plugin/shared/timelineCards.ts","android/CONTRACT.md"]},"dependsOn":["paseo-watch-overview","bot-dispatch-and-pool","cross-host-media-and-security"],"sections":[{"id":"ui-invariants","title":"前端架构与 KFL 强制视觉交互约束","global":true},{"id":"screens-and-topbar","title":"视图注册、桌面分栏与顶栏对齐机制","global":false},{"id":"settings-and-pool-ui","title":"设置页重构：多行人格编辑器、模型池选择器与记忆面板","global":false},{"id":"timeline-cards-and-android","title":"7 类 32px 默认收起卡片与 Android 伴侣衔接","global":false}]}
-->
<!-- starcode:section ui-invariants -->
# 前端架构与 KFL 强制视觉交互约束

1. **React Native 原语铁律**：所有插件 UI 组件（`plugin/index.client.tsx`、`plugin/client/*.tsx`）必须仅使用 `react-native` 原语与 `@getpaseo/plugin/client(/ui)`，严禁直接渲染 HTML 元素或使用 `className`/`onClick`。浏览器样式补丁与 DOM 宿主协调统一收敛于 `plugin/client/web.ts`。
2. **零焦点外框（KFL INT-2 / INT-3 / INT-3a）**：
   - 所有交互按钮、卡片折叠条、输入框、多行文本框与模型池控件在 Web 端必须应用 `NO_OUTLINE_WEB`（`outlineStyle: "none", outlineWidth: 0, boxShadow: "none"`）并在 `ensureWatchCardStyles()` 中对 `[data-testid="pw-settings-root"]`、`[data-testid="pw-mem-root"]`、`[data-testid="pw-dispatch-pool"]` 及全部 7 类时间线卡片按钮强制禁用 `outline` 与 `box-shadow` 焦点环。
   - 焦点与悬停态仅通过既有边框色、背景微调（`surface1` → `surface2`）或文字/图标色彩平滑变化呈现，不新增左侧强调色条、下划线或装饰点。
3. **主题继承（Inherit）与操作频次分层**：
   - 严格读取 `theme.colors.*`，不写死浅/深色 hex；与 FanFrame 直角炭灰主题保持几何与色彩一致。
   - 记忆卡片操作按钮（`pw-mem-actions`）默认隐藏，仅在 `:hover`、`:focus-within` 或编辑态零抖动浮现，并通过 `@media (pointer: coarse)` 为触屏提供常显兜底；支持 `prefers-reduced-motion: reduce`。
4. **草稿防覆盖与真实状态**：
   - 任何受异步 RPC 驱动的编辑器（设置页人格/模型池、队列页 Bot 设定弹窗）在后台流事件或 React Query 刷新时严禁覆盖用户正在编辑的脏草稿；所有保存失败必须保留草稿并展示真实错误。

<!-- starcode:section screens-and-topbar -->
# 视图注册、桌面分栏与顶栏对齐机制

## 入口与状态同步（`plugin/index.client.tsx`、`plugin/client/useWatchStore.ts`）

- **注册视图**：
  - `watch-queue`（全屏待关注页）与 `watch-queue-dock`（工作区 `explorer` 侧栏 Dock，共用 `WatchQueuePanel` 组件，通过 `dockMode` 区分紧凑样式与下拉定位）。
  - `watchtower` 默认挂载 `WatchBotConversation`。页面按主机隔离，输入框按逻辑对话 ID 挂载。轮换后仅重绑原生时间线订阅，状态通知与裁剪 RPC 无论谁先返回，都不会跳转或抢焦点。缺少时间线订阅的旧客户端和显式原生引用交接仍使用 `WatchtowerScreen` 进入原生会话。
  - `useConversation` 串行读取尾页与更早的消息，每页最多 48 条。订阅就绪、流式变更和重连触发合并刷新，15 秒轮询兜底。用原会话、时间线版本与起始序号定位消息，替换正在生成的同一行。回执按稳定投递 ID 去重，同文问答保留独立气泡。
  - Web 同时渲染至多 144 条。上翻补页前记录第一条可见消息及纵坐标，插入后校正位置。回到底部后恢复跟随。正文复用 Markdown、媒体和插件卡片，历史媒体按需加载。普通重置会结束当前逻辑对话，旧草稿不能跨重置提交。
  - 浏览器回归用 `tests/continuous-chat-browser.test.mjs`。设置 `WATCH_CHAT_SHOTS=1` 可在 `docs/review-shots/continuous-chat-scheme-c/` 生成连续轮换、双版本（0.20 / 0.21）顶栏会师、宽屏队列切换、按需媒体加载与移动端高清截图。使用独立 Chromium、模拟的 Paseo 宿主与测试消息，执行实际页面、服务端裁剪、媒体鉴权分片、持久化和发送逻辑。
  - 项目对话在 Web 和 React Native 每页取 64 条，最多保留 128 条消息。向前翻页按消息 ID 去重并裁掉较新端，点「回到最新记录」重新加载尾页。待决卡独立保留。项目记录稀疏时每次最多扫描 4 页原生时间线，结果为空但仍有历史时继续显示翻页入口。
  - `watch-settings`（设置 -> 插件 -> 观星台）。
  - 侧栏入口 `watchtower-nav`（`WatchSidebarItem`）与全局命令面板 `open-watchtower`、`open-watch-queue`。
- **流订阅与抗抖动刷新**：`index.client.tsx` 维持单条 `watch.events` 订阅（断线指数退避 `500ms..15s`，上限 6 次后待摘要成功自愈）、15 秒低频摘要兜底轮询、单飞 `pendingSummaryRpc` 复用与 `countsRevision` 单调版本比较，避免旧响应倒灌计数。

## 桌面顶栏与分栏检测（`plugin/client/web.ts`、`WatchQueuePanel.tsx`）

- **跨主机共享**　保持 `SHARED_MANAGER_VERSION = 12` 兼容旧主机，通过递增 `SHARED_MANAGER_REVISION` 升级共享实例。
- **桌面挂载**　视口宽度达到 640px 时，须在主标题行找到 `workspace-header-title` 或 `plugin-surface-title`。标题暂缺时等待恢复，禁止仅凭 `menu-button` 定位。侧栏和带有 `sidebar-search` 或 `sidebar-global-new-workspace` 的独立操作栏均受保护。
- **尺寸与可见性**　桌面端仅隐藏由页签条替代的标题、导航以及插件页重复的宿主主机选择器/关闭按钮（`plugin-host-filter-trigger`、`plugin-surface-close`），使「星台对话」与「待关注」双页签共享完全一致的顶栏布局、项目筛选器与主机切换器。保留宿主标题行、窗口拖拽层（`data-window-drag-region`）及外层容器的高度、内外边距与边框。分栏时仅调整观星台自己的 `paseo-watch-dock-header`，使按钮与主标题行居中对齐。
- **宽屏分栏与移动端适配**：原生工作区路由（`/workspace/<botWorkspaceId>`）下桌面宽屏支持右侧 `watch-queue-dock` 分栏并持久化折叠偏好（`paseo-watch:dock-collapsed`）；独立连续对话插件页（`watchtower`）及启用连续对话时的待关注页保持顶栏双页签（「星台对话」/「待关注」）常显，不误隐页签或将独立待关注页循环重定向，顶栏项目筛选直达独立 `watch-project` 页面；移动端（`layout.compact`）收拢为单栏双行紧凑顶栏。

## 待关注队列与交互卡片（`WatchQueuePanel.tsx`、`EventCard.tsx`）

- 筛选标签：`pending`（待处理）、`all`（全部）、`permission`（权限）、`question`（提问）、`failed`（出错）、`completed`（完成）。
- 支持多主机筛选、直回目标对话（`steer` 插话 / `interrupt` 打断 + 图片与附件上传）、待权限卡片一键批准/拒绝与显示 Bot 审批提案（`botProposal`）、交互式单选/多选/文本提问卡片、手动归档/重开与批量清理已处理。
- 原生提问和审批共用 `EventCard`。当前 Bot 对话按事件 ID、主机、代理和类别匹配待关注记录，只有匹配到未决请求才显示操作。可安全转换的转发消息直接展示卡片。未转发的请求和必须保留原生消息分界的请求，在 Bot 空闲时按 `watch-request:<事件 ID>` 补一张卡，不唤醒 Bot。两处共享事件流和操作结果，销项后对话保留只读摘要，旧消息不能恢复已解决的请求。
- 已自动收敛的完成卡片保留 `forwardDelivered` 标示（「已转交 Bot」），空队列提示明确说明已转交完成通知已收敛至「全部 / 完成」，而审批、提问与出错仍留在「待处理」。

<!-- starcode:section settings-and-pool-ui -->
# 设置页重构：多行人格编辑器、模型池选择器与记忆面板

`plugin/client/WatchSettingsScreen.tsx` 配合 `DispatchPoolEditor.tsx`、`dispatchPoolModel.ts` 与 `WatchMemoryPanel.tsx` 将插件设置页划分为职责清晰的独立模块，严格对齐 `docs/bot-settings-contract.md`：

1. **观星 Bot 人格设定（独立多行编辑器）**：
   - 启动时先以 `watch.get-bot-settings({})` 异步回显有效人格（不等待 Provider 探测，不锁死挂载初期空值），完整保留多行换行与首尾空白，并显示字数与行数统计。
   - 区分 `savedPersona` 与 `personaDraft`，后台刷新仅在 `!personaDirty` 时同步草稿；切换主机时自动重置本地基线。
   - 提供「保存」（`recreateBot: false`）与「保存并立即应用」（`recreateBot: true`）两个独立动作；调用 `watch.save-bot-persona` 若返回 `ok: false`，展示错误并回读最新有效人格。
   - 宿主设置整表保存（`handleSaveHostSettings`）的脏检查排除人格编辑区，提交时原样透传 `settings.values.botPersona`，防止覆盖独立人格。
2. **派发模型池选择器（`DispatchPoolEditor.tsx` + `dispatchPoolModel.ts`）**：
   - 支持 4 种模式切换：`auto`（自主决定，`[]`）、`all`（全局全选，`"all"`）、`single`（锁定单个组合，单元素规则数组）、`multi`（多选白名单，规则数组）。
   - 多选模式下支持 Provider / Model / `thinkingOptionId` 三级联动：勾选全部思考等级自动折叠为模型级规则，取消单级思考等级自动展开同级模型与剩余等级，全选过滤缺失 `thinkingOptions` 时自动隐藏等级选择器。
   - 支持多主机目录切换（`catalogServerId` 传给 `watch.get-bot-settings({ includeProviders: true, serverId })`），仅切换浏览目录，保存始终落盘到当前观星台；通过 `findUnavailableRules()` 识别并**无损保留**当前主机目录中不存在或已离线的已保存远端规则，编辑其他条目时不误删它们。
   - 提交前经 `normalizeDispatchPool()` 清洗非法片段与冗余子规则并调用 `watch.save-dispatch-pool`，失败时保留草稿。
3. **持久化记忆管理（`WatchMemoryPanel.tsx`）**：
   - 同区的「对话档案」由 `WatchHistoryPanel.tsx` 独立按需读取，只展示当前页纯文本。收起时释放当前页，丢弃迟到的响应，不提供写入记忆或执行操作的入口。
   - 支持按 6 类（偏好 / 项目 / 任务目标 / 主机 / 规则 / 备忘）新建、行内编辑与删除记忆，调用 `watch.upsert-memory` / `watch.delete-memory` 并失效相关缓存；长文支持垂直拉伸多行文本框。
4. **宿主基础配置区**：
   - 观星 Bot 自身 Provider / Model / Mode / `thinkingOptionId`（变更后联动 `watch.update-bot-config` 重建 Bot）、默认派发权限模式（`default` / `accept-edits` / `plan` / `full-access`）、事件订阅与完成自动归档分钟数（`0..1440`）、最大保留条数（`20..500`）、自动转发与代审批开关、媒体全路径开关与额外允许目录列表。

<!-- starcode:section timeline-cards-and-android -->
# 7 类 32px 默认收起卡片与 Android 伴侣衔接

## 7 类星台时间线卡片（`plugin/client/WatchTimelineCards.tsx`、`plugin/shared/timelineCards.ts`）

所有 7 类卡片统一通过 `CollapsibleTimelineStrip` 封装，默认 `expanded = false`，收起态为单行紧凑条，外高 `32px`（`styles.cardShell` `borderWidth: 1` + `styles.stripButton` `minHeight: 30, paddingVertical: 5`），含图标、状态标签、标题与单行摘要、时间/耗时及旋转指示箭头；展开区复用 `WatchCollapsible`（200ms CSS Grid 动画）并自动过滤内部系统提示词行（`sanitizeTimelineText`）：

| # | 卡片 `kind`（v1） | `testID` | 来源与展示内容 |
|---|---|---|---|
| 1 | `watch-receipt` | `paseo-watch-receipt-card` | `user_message` 转换；异步派发/传话/审批回执（`accepted` / `queued` / `running` / `ok` / `blocked` / `failed`）与来源元信息、ID 一键复制 |
| 2 | `watch-forward` | `paseo-watch-forward-card` | `user_message` 转换；自动转发或派发回调事件（权限/提问/出错/完成），展开后渲染 `WatchRichContent`（含点击加载媒体块） |
| 3 | `watch-dispatch-status` | `paseo-watch-dispatch-status-bar` | 服务端直接写入的派发状态条（`accepting` 至 `completed` / `failed` 8 阶段与耗时） |
| 4 | `watch-handoff` | `paseo-watch-handoff-card` | `user_message` 转换；在待关注卡片点选并转交给观星 Bot 的上下文交接卡片 |
| 5 | `watch-context-restored` | `paseo-watch-context-restored-card` | Bot 重建或切换模型后的上下文恢复摘要（恢复回合数、活跃/近期派发数与记忆数） |
| 6 | `watch-memory-notice` | `paseo-watch-memory-notice-bar` | 记忆写入/更新/移除通知（展示 `key`、类别与 `scope`、记忆正文） |
| 7 | `watch-patrol` | `paseo-watch-patrol-card` | `user_message` 转换；定时巡检唤醒卡片（展示巡检原因、预定时间与脱噪正文） |

此外，`contributeWatchTimelineCards()` 还注册了 `watch-rich-message` 转换与渲染器，将含 `fanframe-media` / `dsh-media` 块的 `assistant_message` 渲染为 `WatchRichContent` 内联预览与下载块。

原生对话折叠工具调用前，Paseo 会先执行插件转换。转换后的用户消息和 Bot 自发消息丢失原生触发类型。若相邻回合 ID 不全（例如前一行是通过 `timeline.append` 写入的无 `turnId` 决策卡 `watch-decision`、回执卡 `watch-receipt` 或派发状态卡 `watch-dispatch-status`），宿主就可能把上一轮的最终正文折进下一轮的工具列表。`nativeTurnGuard` 直接绑定当前主机观星 Bot 时间线（不依赖前台 URL 路由，防止保留后台面板缓存未转换行），按消息 ID 或调用 ID 批量核对投影并按需向前分页（最多 8 页 / 1280 行）：在可确认回合边界时直接走 `addTimelineTransformer` 替换为插件卡片；当紧邻无 `turnId` 插件行而必须保留原生触发行时，Web/Desktop 端由 `boundaryTimelineCards` 在该行 `streamItemWrapper` 内原位挂载同规格 ~32px 默认折叠卡片或经服务端 HMAC 验签的 `WatchQuotedReplyCard`（`watch-quoted-reply`，隐藏 `[星台引用 ...]` 与 `<watch-external-quote-data>` 裸标签，保留回跳定位、虚拟化摘录展开与「引用整条」能力）/ `WatchProjectReplyCard`（`watch-project-reply`），并隐藏内层原生 `UserMessage` 气泡（保留上一轮 `CompletedTurnFooterRow` 与虚拟列表行高测量；异步 `watch.verify-timeline-replies` 验签晚于首轮 `nativeTurnGuard.read()` 返回时直接复用已缓存 `rowMeta` 升级挂载，无需重复拉取时间线，未验签的伪造 `[星台引用 ...]` 消息则保持原生纯文本；已配对独立 `watch-request:*` 被动提问卡的队列触发行仍由 `pairedQuestionNotices` 隐藏）。流式片段和普通工具输出不参与替换。

## Android 伴侣壳衔接（`android/CONTRACT.md`）

- Android 端通过 `WebViewHost.kt` 完整加载 Paseo Web UI 并通过 `notifyAndroidWatchCounts` / `notifyAndroidWatchRoute` 桥接多主机计数与路由切换，天然继承插件前端与 FanFrame 主题。
- 原生后台服务（`PaseoWatchService.kt` + `PaseoWsClient.kt`）直连当前活跃路由（LAN / 官方 Relay E2EE / 自定义反代）订阅 `watch.events` 并去重推送系统通知；通知正文强制脱敏（仅状态、标题与主机名）。
- 核心 Kotlin 数据模型、协调器 API 与深链 Intent Extra 冻结于 `android/CONTRACT.md`，本轮 `v0.1.9` 插件增量未改变 Android 端契约。
