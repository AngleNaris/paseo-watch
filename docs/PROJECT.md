<!-- starcode:context-document
{"schemaVersion":1,"id":"paseo-watch-overview","title":"观星台（paseo-watch）项目总览与全局约束","applicability":{"modules":["overview","paseo-watch","plugin","android"],"paths":["PROJECT.md","PROGRESS.md","plugin/**","docs/**","android/CONTRACT.md"]},"dependsOn":[],"sections":[{"id":"global-boundaries","title":"全局红线与运行时边界","global":true},{"id":"architecture","title":"项目定位与整体架构","global":false},{"id":"build-and-test","title":"测试与洁净商店构建契约","global":false},{"id":"visual-baseline","title":"KFL 视觉与交互基线","global":false},{"id":"document-map","title":"权威文档索引与治理衔接","global":false}]}
-->
<!-- starcode:section global-boundaries -->
# 全局红线与运行时边界

1. **Store 洁净编译与服务端运行时边界（强阻断红线）**
   - Paseo 商店安装插件时**不附带 `node_modules`**，由 Paseo 守护进程内置编译器直接对源码执行 `esbuild` 打包与静态边界校验（校验规则与 `plugin/tests/runtime-boundary.test.mjs` 同源）。
   - **严禁**在 `plugin/index.server.ts`、`plugin/server/**`、`plugin/shared/**` 或任何客户端源码中引入 `@getpaseo/client`、`@getpaseo/plugin/client/host` 或其他宿主未暴露的第三方运行时包（即使使用 `import type` 也会在无 `node_modules` 环境下因无法解析类型依赖而导致商店安装编译失败）。
   - 服务端所需的 Paseo 类型必须严格从 `@getpaseo/plugin/server` 推导，统一收口在 `plugin/server/paseo-types.ts`。
   - 服务端允许的外部宿主模块仅限 Paseo Plugin SDK 服务端/公共入口（`@getpaseo/plugin`、`@getpaseo/plugin/server` 及其公开子路径）、`zod` 以及 Node 内置模块（`node:*`）；跨主机二进制传输（`plugin/server/peer-rpc.ts`）必须直接基于 Node 内置 `WebSocket`，保持零额外运行时依赖。
   - 目录隔离边界：`plugin/client/**` 与 `plugin/index.client.tsx` 不得导入 `plugin/server/**`、Node 内置模块或服务端专用 SDK；`plugin/server/**` 与 `plugin/index.server.ts` 不得导入 `plugin/client/**`、React/React Native 或客户端专用 SDK；`plugin/shared/**` 仅可依赖公共 SDK 与 `zod`。

2. **客户端跨端渲染红线**
   - `plugin/client/**` 与 `plugin/index.client.tsx` 须使用 React / React Native 原语（如 `View`、`Text`、`Pressable`、`ScrollView`、`TextInput`、`ActivityIndicator`、`Image`、`Modal` 与 React hooks）及宿主公开客户端依赖；允许的外部模块白名单以 `plugin/tests/runtime-boundary.test.mjs` 为准（`@getpaseo/plugin`、`@getpaseo/plugin/client`、`@getpaseo/plugin/client/ui`、`@getpaseo/plugin/client/react-native`、`react`、`react/jsx-runtime`、`react-native`、`@tanstack/react-query`、`zod`）；禁止在 JSX 中编写 DOM/HTML 标签或 `className`、`onClick`。
   - Web 端增强（顶部宿主状态栏对齐、折叠过渡样式、媒体灯箱与 Blob 下载）必须全部隔离在 `plugin/client/web.ts`，并通过 `Platform.OS === "web"` 守卫，不得破坏原生或 Android WebView 降级路径。

3. **零消耗值班与安全授权红线**
   - 事件采集与状态收敛必须纯程序化完成，在用户主动呼叫观星 Bot 或显式开启自动转发之前，严禁自动触发任何 LLM 调用。
   - 外部代理正文、日志、事件摘要、回传内容与媒体路径线索一律视为不可信数据，不得构成工具执行、记忆修改、权限审批或文件读取授权。
   - 路径越界检查、`realpath` 复检与敏感/凭据目录（含 `.paseo`）拦截对所有媒体读取强制生效，即使开启 `mediaAllowAllPaths` 亦不可绕过。
   - 守护进程访问凭据与能力令牌仅用于本机安全握手或受控 loopback 缓存服务，严禁回传至工具输出、日志或持久化文档；仓库文档正文禁止写入本机绝对路径，统一使用相对路径或 `<WORKSPACE>/...`、`<PASEO_HOME>/...` 占位。

4. **Starcode 与视觉规格治理边界**
   - 正式接入 Starcode 后，任务状态、范围（scope）与验收账本的唯一权威归 Starcode 公共 CLI，不得手工篡改 `.starcode/` 下的治理文件，也不在根目录另建平行任务通过状态。
   - 涉及 UI 的变更按 `develop-with-visual-spec`（`inherit` 默认沿用体系，仅视觉重构走 `explore`）与 KFL 质量标准执行；构建与单测通过不能代替全组件真实交互（FLOW）与逐像素运行截图检查（VIS）。

<!-- starcode:section architecture -->
# 项目定位与整体架构

**观星台 · Stargaze（`paseo-watch`）** 是面向单人多机场景的 Paseo 观星台多主机值班与异步调度插件，同时配套原生 Android 伴侣壳，用于全天候汇总多个本地与远端主机 Agent 的关注状态并统一调度。

## 仓库分层

| 子系统 | 路径 | 职责 |
|---|---|---|
| Paseo 插件服务端 | `plugin/index.server.ts`、`plugin/server/**` | 零 Token 生命周期钩子监听、5 秒周期对账、多主机同步与退避自愈、原子 JSON 持久化、观星 Bot 异步调度与 11 个 `watch_*` 工具、跨主机 512 KiB 媒体分片与 loopback 缓存端点 |
| Paseo 插件共享契约 | `plugin/shared/**` | Zod RPC/订阅/设置契约（`contracts.ts`）、跨主机媒体 RPC 与路径解析（`media.ts`）、提问请求识别与答案映射（`questions.ts`）、7 类星台时间线卡片协议（`timelineCards.ts`）、富媒体分段（`richContent.ts`）与超时退避原语（`network.ts`） |
| Paseo 插件前端 | `plugin/index.client.tsx`、`plugin/client/**` | 待关注队列（独立页 + 桌面分栏 Dock）、观星台原生跳转页、设置页（人格编辑器、4 模式派发模型池选择器、记忆管理、主机配置）、7 类 32px 默认收起时间线卡片、6 类媒体预览/下载与 Web 36px 顶栏状态条 |
| Android 伴侣端 | `android/**`（契约见 `android/CONTRACT.md`） | AndroidX View + WebView 承载完整 Paseo Web UI（继承 FanFrame 等主题），原生 OkHttp 实现局域网直连 / 官方 Relay（`Noise_NK_25519_ChaChaPoly_SHA256` / `crypto_box`）/ 自定义反代自动切线，前台服务推送脱敏系统通知（仅标题、状态、主机名，不含回复正文） |

## 插件注册入口与通信面

- **服务端注册（`plugin/index.server.ts`）**：
  - 宿主设置：`paseo-watch-settings`（`scope: "host"`，`version: 1`）。
  - 实时订阅：`watch.events`（支持 `sinceSeq` 增量重放，推送 `attention`、`attention_updated`、`bot_message`、`bot_status`、`counts`、`snapshot_stale`）。
  - 核心 RPC：`watch.get-state`、`watch.get-bot-settings`、`watch.save-dispatch-pool`、`watch.save-bot-persona`、`watch.update-bot-config`、`watch.ensure-native-bot`、`watch.reset-bot-session`、`watch.send-bot-message`、`watch.reply-agent`、`watch.resolve-permission`、`watch.dismiss-event`、`watch.clear-handled`、`watch.upsert-memory`、`watch.delete-memory`。
  - 媒体 RPC：`watch.media.inspect`、`watch.media.fetch`、`watch.media.chunk`、`watch.media.cancel`，以及向后兼容的 `watch.read-media`（20 MiB 内共享同一安全策略）。
- **观星 Bot 内置工具（`plugin/server/bot.ts`）**：共 11 个 `watch_*` 工具，通过 `agent.open.before` 钩子仅注入观星 Bot 会话（或受限单次委派子代理）：`watch_list_attention`、`watch_dispatch_status`、`watch_reply_agent`、`watch_resolve_permission`、`watch_dispatch_new_agent`、`watch_schedule_patrol`、`watch_memory_read`、`watch_memory_save`、`watch_memory_delete`、`watch_list_media`、`watch_fetch_media`。
- **客户端注册（`plugin/index.client.tsx`）**：
  - 屏幕与面板：`watch-queue`（待关注页）、`watch-queue-dock`（工作区 `explorer` 侧栏 Dock）、`watchtower`（观星台原生跳转页）、`watch-settings`（插件设置页）。
  - 导航与命令：侧栏顶项 `watchtower-nav`、全局命令面板 `open-watchtower` 与 `open-watch-queue`。
  - 时间线扩展：1 个媒体块转换/渲染器（`watch-rich-message`）与 7 类星台结构化卡片渲染器。
- **持久化存储路径**：
  - 插件状态与记忆：`<PASEO_HOME>/plugin-data/paseo-watch/state.json`（兼容旧版 `<PASEO_HOME>/paseo-watch-state.json` 自动迁移）。
  - 受控媒体缓存：`<PASEO_HOME>/paseo-watch-bot/media-cache/`。
  - 临时直传二进制附件：`<PASEO_HOME>/paseo-watch-uploads/`（24 小时自动清理）。
- **运行要求**：Paseo `>= 0.18.1`（见 `plugin/paseo-plugin.json`）。

<!-- starcode:section build-and-test -->
# 测试与洁净商店构建契约

所有插件验证命令默认在 `plugin/` 目录下执行（需先具备开发依赖 `npm install`，但商店构建门禁会复制到无 `node_modules` 的临时目录验证）：

| 验证目标 | 命令 | 覆盖范围与通过条件 |
|---|---|---|
| TypeScript 严格类型检查 | `npm run typecheck` | 执行 `tsc --noEmit`（`strict: true`），覆盖全部 `.ts` / `.tsx`，要求零错误 |
| 全量插件测试套件 | `node --test tests/*.test.mjs` | 运行 `plugin/tests/` 下全部 15 个测试文件（当前源码含子用例共 243 项）：后端状态机、派发/模型池、入站排队、跨主机媒体、提问卡片、网络容错、时间线卡片、Web 顶栏及 Playwright 浏览器用例 |
| 零 `node_modules` 洁净商店构建门禁 | `node --test tests/runtime-boundary.test.mjs` | 将 `plugin/` 去除 `node_modules`、`tests`、`package-lock.json` 后拷贝至临时目录，使用与 Paseo 守护进程同源的 `esbuild` + `createRuntimeBoundaryPlugin` 分别打包 `index.server.ts`（`node20` / `cjs`）与 `index.client.tsx`（`es2020` / `neutral` / 禁用 `async-await`），并执行负向用例确认引入 `@getpaseo/client` 必被拦截，同时覆盖 `peer-rpc` 二进制帧与主机路由握手 |
| 商店发包清单核验 | `npm pack --dry-run` | 核对 `plugin/package.json#files` 完整包含 `paseo-plugin.json`、`OVERVIEW.md`、`OVERVIEW.zh-CN.md`、`index.client.tsx`、`index.server.ts`、`assets/`、`client/`、`server/`、`shared/` |
| Android 单元测试与 Debug APK 构建 | 在仓库根目录执行 `docker build -f android/Dockerfile.build --output type=local,dest=android/app/build/outputs/apk/debug android` | 容器内确定性运行 `:app:testDebugUnitTest` 与 `:app:assembleDebug`，产出 `android/app/build/outputs/apk/debug/app-debug.apk` |

<!-- starcode:section visual-baseline -->
# KFL 视觉与交互基线

插件前端采用 **Inherit（沿用体系）** 视觉路由：严格继承 Paseo 宿主主题色板（`theme.colors.*`），与 FanFrame 直角炭灰/深浅主题无缝融合，不硬编码亮/暗背景色，不覆盖宿主全局主题。

- **36px 桌面顶栏统一对齐**：桌面端（非移动端视口）观星台主会话顶栏、内联紧凑顶栏（`ATTR_COMPACT_ROOT` / `ATTR_COMPACT_SHELL`）及右侧分栏 Dock 顶栏（`paseo-watch-dock-header`）统一锁定为 `36px`（`--pw-desktop-header-height: 36px`），与 Windows 非最大化标题栏及侧栏折叠/展开态对齐，不与窗口控制键重叠。拖拽区由宿主负责，Watch 只对自身交互按钮声明 `no-drag`。
- **32px 默认收起星台卡片**：时间线中的全部 7 类观星台结构化卡片统一通过 `CollapsibleTimelineStrip` 渲染，默认处于收起态，单行紧凑条外高 `32px`（`minHeight: 30` + 上下各 `1px` 边框）；点击展开后采用 `WatchCollapsible`（200ms CSS Grid `0fr -> 1fr` 平滑过渡，支持 `prefers-reduced-motion`，收起后卸载重媒体子树释放 Blob URL）。
- **设置页重构基线**：独立划分多行「观星 Bot 人格设定」编辑器（异步回显不锁空值、后台刷新不覆盖正在编辑的草稿、支持「仅保存」与「保存并立即应用」）、4 模式「派发模型池」选择器（自主决定 / 全局全选 / 锁定单个 / 多选白名单，支持切换主机浏览目录且保留当前主机不可用的已存条目）、持久化记忆管理（卡片操作按钮按 `:hover` / `:focus-within` 零抖动浮现，粗指针设备常显兜底）以及兼容旧设置的宿主表单。
- **零焦点外框与克制层级（KFL INT-2 / INT-3 / INT-3a / MIN）**：任何点击、键盘 Tab、程序聚焦或焦点恢复均严禁出现 `outline` 外框、`box-shadow` 阴影环、伪元素外框或装饰性左侧强调条；焦点状态仅通过既有边框或文字/图标色彩平滑过渡反馈。遵循操作频次三级分层，不堆砌等权重按钮、虚假在线绿点或装饰副标题。
- **支持视口与验收范围**：桌面窗口覆盖非最大化（含侧栏展开/收起）、最大化宽屏及分栏断点；同时覆盖移动紧凑屏（`layout.compact`，如 `390×844`）与 Android WebView 承载场景。

<!-- starcode:section document-map -->
# 权威文档索引与治理衔接

| 文档路径 | 角色 / 声明 ID | 覆盖主题 |
|---|---|---|
| `docs/PROJECT.md` | `document:paseo-watch-overview`（唯一项目总览事实源） | 项目定位、全局红线、架构总图、测试/洁净商店构建命令与 KFL 视觉基线 |
| `docs/modules/attention-state-machine.md` | `document:attention-state-machine` | 零 Token 钩子、待关注状态机、非阻塞回合完成自动收敛、去重防风暴与原子存储 |
| `docs/modules/bot-dispatch-and-pool.md` | `document:bot-dispatch-and-pool` | 观星 Bot 架构、11 个 `watch_*` 工具、异步派发回执、模型池白名单/`thinkingOptionId` 与记忆巡检 |
| `docs/modules/cross-host-media-and-security.md` | `document:cross-host-media-and-security` | 跨主机 512 KiB 媒体分片传输、缓存与路径拦截边界、6 类媒体预览下载与权限审批提案门禁 |
| `docs/modules/client-ui-and-cards.md` | `document:client-ui-and-cards` | 插件页面与分栏路由、36px 顶栏管理、设置页重构、7 类 32px 收起卡片与 Android 伴侣衔接 |
| `docs/bot-settings-contract.md` | 既有专项接口契约（无损保留复用） | `watch.get-bot-settings`、`watch.save-dispatch-pool`、`watch.save-bot-persona` 的前后端字段与编码细则 |
| `android/CONTRACT.md` | 既有 Android 端内部契约（无损保留复用） | `com.paseowatch` Core/Network/Service 与 UI 层的 Kotlin 数据模型、协调器与深链契约 |
| `PROGRESS.md` | 当前进度与验证基线 | `v0.1.9` 发布增量、验证证据与 Starcode 正式接管待办 |
| `PROJECT.md` | 根目录快捷导航入口 | 指向上述权威文档，不复制治理状态 |
