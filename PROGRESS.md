# 观星台（paseo-watch）进度与验证基线

- **更新日期**：2026-12-17
- 发布标签为 `v0.1.16` 与 `v0.1.16-store`，插件版本为 `0.1.16`。商店版 Bot 只能提交权限提案，最终由用户确认。
- 隐藏恢复工作区时残留的原生标签，文件与媒体预览可返回当前 Bot 对话。减少向上滚动时的布局抖动，修复跨未绑定卡片的引用回复和项目回复显示。
- 重整 Bot 设定与长期记忆面板，模型下拉选单显示完整目录，派发池保留各服务的思考等级。保留会话内的服务切换，慢创建时复用在途请求。
- 项目名称优先复用远端工作区缓存，减少重复建连。远端时间线按尾部 32 项读取，每台主机每轮补充信息时最多发起 4 次读取，单个 Agent 失败后独立退避。
- 单栏视图切换「星台对话」和「待关注」时保持顶栏布局一致，隐藏重复的主机选择控件。
- 修复回传卡在未绑定回合的插件消息之后，以及切回已挂载面板时的渲染，保留原生回合分界。
- Bot 对话可跨裁剪连续查看。转交附带事件正文，断线重连后恢复派发和原生请求，排队中的提问卡保持可见并避免重复转发。
- 修复 Claude 多题回答和原生回合分界。派发可指定主机支持的思考强度，桌面标题栏和队列标题恢复拖动。
- 观星 Bot 支持随时手动裁剪和按压缩次数自动裁剪。裁剪完成后，正在查看该 Bot 的用户会切换到新对话，在途派发继续回传。
- 段落引用按钮与段首顶对齐。减少宿主样式重算、队列重复渲染和附件布局读取，修复离开页面后输入框与停靠栏清理不完整的问题，忽略隐藏标签栏的无关变化。
- 修复跨平台打开、主机路由与媒体回退。Watch 可独立渲染媒体，与 FanFrame 同装时支持媒体与图表混排。
- 原生 Paseo 与 FanFrame 侧栏按项目标识隐藏观星 Bot 工作区，并保留相邻项目与工作区。
- 视觉验收截图保留在本地。
- 2026-12-07 已完成 Starcode V3 正式接管验收。工作区绑定为 `ready`，进度页已绑定。项目总览与四份模块契约共 5 份、21 节，均已通过 `context index --purpose orient` 分页核验。初始化预检映射 14 份文档，跳过 0 份。KFL 按 `host_only` 命中宿主交互与网格探针。下文接管待办保留为历史记录，以本条为准。

---

## 一、已发版历史基线（`v0.1.0` → `v0.1.8`）

| 版本 | 提交 | 标签 | 核心里程碑 |
|---|---|---|---|
| `v0.1.0` | `f4cad2a` | `v0.1.0` | 初版观星台插件与 Android 伴侣端落地（零消耗监控、直回/审批、原生观星 Bot、Relay + LAN 切线） |
| `v0.1.1` | `2f7ab4b` | `v0.1.1` | 自动转发、`goal` 长期记忆、权限提案门禁、媒体预览与顶栏修复 |
| `v0.1.2` | `4ca0c98` | `v0.1.2` | 宽屏分栏布局、自动转发卡片、跨主机媒体协议与顶栏打磨 |
| `v0.1.3` | `79ffe6c` | `v0.1.3` | 防风暴加固、顶栏稳定性及插件/Android 弱网韧性 |
| `v0.1.4` | `8a3cb2c` | `v0.1.4` | 多主机降级展示、交互式提问卡片与远端退避自愈 |
| `v0.1.5` | `07f39b5` | `v0.1.5` / `v0.1.5-store` | 桌面窗口拖拽区、平滑卡片折叠、长文换行与 SVG 校验 |
| `v0.1.6` | `bea74d0` | `v0.1.6` / `v0.1.6-store` | 真实工作区预览、移动端顶栏稳定、分栏开关与记忆加固 |
| `v0.1.7` | `a5185b6` | `v0.1.7` / `v0.1.7-store` | 商店无 `node_modules` 运行时边界修复（移除 `@getpaseo/client`，改用 Node 内置 WS `peer-rpc`）及全 6 类媒体一键下载按钮 |
| **`v0.1.8`** | **`5ea4180`** / **`4a9f0b4`** | **`v0.1.8`**（`5ea4180`）<br>**`v0.1.8-store`**（`4a9f0b4`） | **上一版**：修复 Windows 非最大化标题栏重叠与侧栏分栏检测（主仓库标签 `v0.1.8` 指向 `5ea4180`，商店发包标签 `v0.1.8-store` 指向 `4a9f0b4`） |

---

## 二、`v0.1.9` 发布增量

本阶段围绕 4 组核心增量完成代码落地（涵盖顶栏与设置页视觉实拍验收、回合完成自动收敛、模型池/人格回显及观星 Bot 入站排队防打断加固），Android 端无改动（沿用既有基线）：

### 1. 桌面 36px 顶栏对齐加固
- **涉及文件**：`plugin/client/web.ts`（`SHARED_MANAGER_REVISION` 升至 `17`）、`plugin/client/WatchQueuePanel.tsx`、`plugin/tests/web-top-tabs.test.mjs`。
- **实际变化**：
  - 通过 `--pw-desktop-header-height: 36px` 统一主顶栏、内联紧凑顶栏（新增 `ATTR_COMPACT_ROOT` / `ATTR_COMPACT_SHELL` 标记并保留窗口拖拽区）与右侧分栏待关注 Dock 顶栏（`height: 36`、图标 `26px`、`dropdownTop: 75`），修复非最大化与侧栏展开/折叠态下的顶栏高低不齐。
- **视觉证据（4 张实拍）**：
  - `docs/review-shots/header-align-fix/01-desktop-non-maximized-sidebar-open.png`
  - `docs/review-shots/header-align-fix/02-desktop-non-maximized-sidebar-collapsed.png`
  - `docs/review-shots/header-align-fix/03-desktop-maximized-1920x1080.png`
  - `docs/review-shots/header-align-fix/04-mobile-390x844.png`

### 2. 非阻塞回合完成转交后自动收敛
- **涉及文件**：`plugin/server/attention.ts`、`plugin/server/store.ts`、`plugin/server/monitor.ts`、`plugin/server/remote-hosts.ts`、`plugin/server/bot.ts`、`plugin/index.server.ts`、`plugin/client/EventCard.tsx`、`plugin/client/WatchQueuePanel.tsx`、`plugin/tests/backend.test.mjs`。
- **实际变化**：
  - 新增 `forwardedCallbackCompletionNote`（`已转交 Bot 回传`）与 `isForwardedCompletionNote()`，区分自动转发与 Bot 派发回调；**即时归档**仅在向 Bot 投递成功、携带 `eventId` 且类别为 `completed` 时触发；**全路径批量对账**仅归档存在送达证据（`forwardDelivered` 或 `wasForwarded`）的未处理 `completed` 卡片，并跳过已标记 `manuallyReopened` 的手动重开卡片。`permission` / `question` / `failed` 不会因本次投递成功而自动归档，仍按各自既有生命周期（如权限/提问实际处理或新回合替代）收敛。
  - `events` 持久层新增 `manuallyReopened` 标记，防止用户手动重新打开的卡片被对账再次归档；快照丢失 `turnId` 时可匹配已收敛事件并继承 `turnId` 防重复建卡。
  - `EventCard` 对已收敛完成卡片继续展示「已转交 Bot」标记，队列空态说明同步更新。
- **视觉证据（3 张实拍）**：
  - `docs/review-shots/forwarded-archive-fix/01-mobile-pending-blocking-only-390x844.png`
  - `docs/review-shots/forwarded-archive-fix/02-mobile-completed-history-390x844.png`
  - `docs/review-shots/forwarded-archive-fix/03-desktop-split-empty-pending-1288x860.png`

### 3. 后端 `thinkingOptionId`、派发模型池白名单、人格回显与入站排队加固
- **涉及文件**：`plugin/shared/contracts.ts`、`plugin/server/dispatch-pool.ts`（新增）、`plugin/server/delegation.ts`、`plugin/server/bot.ts`、`plugin/server/store.ts`、`plugin/index.server.ts`、`plugin/tests/backend.test.mjs`、`docs/bot-settings-contract.md`。
- **实际变化**：
  - 新增 `DispatchPoolSchema`、`watch.get-bot-settings` 与 `watch.save-dispatch-pool` RPC；`watch_dispatch_new_agent` 支持可选 `thinkingOptionId`，经 `selectDispatch()` 与目标主机真实目录校验，防跨条目拼接与设置并发竞态，并在 `watch_list_attention.structuredContent.dispatchPool` 暴露实时策略。
  - `Store.writeDisk` / `Store.commit` 引入 `requirePersistence` 强持久化模式保护模型池与人格覆盖写入；新增 `botPersonaBase` 协同 `botPersonaOverride`，无损保留多行/空白人格并在宿主侧未改动时保留独立覆盖值，`saveBotPersonaRpc` 放开 8000 字截断上限。
  - 观星 Bot 入站多消息排队防打断（`plugin/server/bot.ts`）：回调、自动转发、停滞通知、定时巡检与异步回执统一经 `queueNotice()` 送入观星 Bot，携带 `sourceAgentId`、`messageId` 与 `activeTurnBehavior: "queue"` 按序排队、不打断当前活动回合（用户主动经 `watch.send-bot-message` 发给 Bot 的消息仍走 `steer`），并在 `plugin/tests/backend.test.mjs` 新增对应排队回归用例。

### 4. 前端设置页重构与 7 类星台卡片 32px 默认收起
- **涉及文件**：`plugin/client/WatchSettingsScreen.tsx`、`plugin/client/DispatchPoolEditor.tsx`（新增）、`plugin/client/dispatchPoolModel.ts`（新增）、`plugin/client/WatchMemoryPanel.tsx`、`plugin/client/WatchTimelineCards.tsx`、`plugin/client/WatchQueuePanel.tsx`、`plugin/client/web.ts`、`plugin/tests/dispatch-pool-ui.test.mjs`（新增）、`plugin/tests/client-network.test.mjs`。
- **实际变化**：
  - 设置页拆分为独立多行人格编辑器（异步回显 + 脏草稿防覆盖 + 「保存 / 保存并立即应用」）、4 模式派发模型池选择器（支持跨主机目录浏览、三层折叠展开与保留远端不可用规则）、记忆面板（悬停/聚焦零抖动浮现操作条 + 粗指针兜底）与兼容旧设置的宿主表单。
  - 全部 7 类星台时间线卡片（`watch-receipt`、`watch-forward`、`watch-dispatch-status`、`watch-handoff`、`watch-context-restored`、`watch-memory-notice`、`watch-patrol`）统一收口至 `CollapsibleTimelineStrip`，默认收起外高 `32px`，全局禁用焦点 `outline` 与 `box-shadow` 光环。
- **视觉证据（9 张实拍）**：
  - `docs/review-shots/settings-ui-overhaul/01-desktop-persona-and-pool-multi-1280x900.png`
  - `docs/review-shots/settings-ui-overhaul/02-desktop-memory-and-pool-single-1280x900.png`
  - `docs/review-shots/settings-ui-overhaul/03-desktop-pool-single-lock-1280x900.png`
  - `docs/review-shots/settings-ui-overhaul/04-mobile-persona-and-pool-390x844.png`
  - `docs/review-shots/settings-ui-overhaul/05-mobile-memory-editing-390x844.png`
  - `docs/review-shots/settings-ui-overhaul/06-desktop-timeline-all-collapsed-1280x860.png`
  - `docs/review-shots/settings-ui-overhaul/07-desktop-timeline-card-expanded-1280x860.png`
  - `docs/review-shots/settings-ui-overhaul/08-mobile-timeline-all-collapsed-390x844.png`
  - `docs/review-shots/settings-ui-overhaul/09-mobile-timeline-card-expanded-390x844.png`

---

### 5. 侧栏与真实时间线

按主机和工作区标识隐藏侧栏行，宿主复用节点后恢复可见性。时间线同时处理普通用户消息和工具调用中的代理消息，清除传输尾标。真实宿主已验证回执、回传卡片展开收起、右侧栏开合和多行人格回显。

## 三、当前验证基线与交付状态

| 证据类别 | 状态 | 范围与真实依据 |
|---|---|---|
| ENG（工程与构建） | main 全量 244 项通过 | TypeScript 检查与零 node_modules 服务端、客户端构建通过。 |
| VIS / FLOW（界面与交互） | 已归档 16 张运行实拍 | 覆盖顶栏 36px 对齐（4 张）、已转交自动收敛（3 张）与设置页/模型池/7 类 32px 收起卡片（9 张），涵盖桌面宽屏/非最大化/分栏与移动端 `390×844` |
| RUNTIME（本机部署） | 本机已热重载生效 | 本机 Paseo 插件已完成热重载并处于运行态；**尚未**提升 `plugin/package.json` 版本号至 `0.1.9`、尚未 `git commit`/`git push`/打 `v0.1.9` 与 `v0.1.9-store` 标签、尚未同步对侧远端主机 |
| DOCS（Starcode 声明式上下文） | 静态加载与隐私核验通过；正式 `context index` 待接入后实测 | **5 份声明文档 / 21 节**（`docs/PROJECT.md` 与 `docs/modules/*.md`）通过 Starcode 只读加载器零错误解析；**8 份文件**（上述 5 份加 `PROJECT.md`、`PROGRESS.md`、`docs/bot-settings-contract.md`）隐私扫描 **0 命中**（无 `absolute_path`、敏感词与旧名残留）；正式工作区初始化绑定后的 `starcode context index` 命令行验收保留在下方待办 |

---

## 四、Starcode 正式接管待办

1. **Starcode 正式初始化与只读基线登记**：
   - 执行 `starcode init`（或既有 Continuity 接入流程）与 `starcode refresh-project`，验证 `starcode context index --purpose orient` 能稳定发现并按模块/路径命中 `document:paseo-watch-overview` 及 `docs/modules/` 下 4 份契约文档。
   - 按需初始化项目术语表（`starcode context glossary`）与只读进度视图（`starcode progress init`），将设计策略保持 `preserve`（沿用 FanFrame Inherit 体系）。
2. **后续迭代规范**：
   - 新增受管模块交付任务时，沿 `docs/<module>.md` 与 `develop-with-visual-spec` 的 `MODULE.template.md` 绑定计划与验收账本，所有插件服务端改动必须维持零 `node_modules` 洁净商店构建全绿。
   - 若后续涉及 Android 伴侣端功能演进（如同步 `v0.1.9` 之外的新协议），需同步核验 `android/CONTRACT.md` 与 Docker APK 确定性构建。
