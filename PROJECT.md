# Paseo Watch — 项目规格与交接入口（G1 / G2 / G3）

- **项目路径**：`<repo-root>`
- **组成**：
  1. `plugin/` — Paseo 插件 `paseo-watch`（值班监控 + 单页统一回复/权限审批 + 可选模型值班 Bot 调度）
  2. `android/` — 原生安卓伴侣壳（自动切换局域网/公网 Paseo 地址 + 完整加载带主题插件的 Paseo Web UI + 常驻前台服务监听并发送系统通知）
- **当前阶段**：G1 / G2 已获用户确认，进入双线并行实现与 G3 验收。
- **网络基线（已验证）**：
  - 官方 Relay：`https://app.paseo.sh`（默认端到端加密 Relay 配对与转发）
  - 自定义公网反代：用户在 App 内填写自定义 HTTPS 地址（如 `https://paseo.example.com`）
  - 局域网直连：用户在 App 内填写局域网地址（如 `http://192.168.1.100:6767`）
  - Paseo 守护进程开启了密码认证（`daemon.auth.password`），WebSocket 升级路径已实测为 `/ws`（HTTP 101）。
  - App 中**所有地址、家庭 Wi-Fi SSID 列表、访问密码、探活超时与通知过滤**均由用户在 App 内自由配置，不写死凭据。

---

## G1：交互逻辑与数据契约

### 1. 用户与核心场景
- **用户**：单人自用（桌面 + 手机全天候管理多个 Paseo 编程 Agent）。
- **场景 A（零 Token 自动值班监控）**：插件后端通过 Paseo 生命周期钩子（`agent.turn.after`、`agent.permission.before`、`agent.permission.after`、`agent.turn.before`、`agent.archive.after`）程序性监听所有非后台、非值班 Bot 自身的 Agent。当任一 Agent 触发 **完成（completed）/ 提问（question）/ 待权限审批（permission）/ 出错（failed）** 时：
  1. 写入本地持久化事件流（`~/.paseo/paseo-watch-state.json`）；
  2. 通过插件订阅 `watch.events` 实时推送给所有客户端（桌面 Web UI、手机 Web UI、安卓原生后台服务）。
- **场景 B（单页汇总回复 & 值班 Bot 调度）**：
  - 用户在 Paseo 侧边栏点击「值班台 / Watch」打开唯一总控页。
  - 页面上方展示所有「需关注」的转发卡片流（按时间倒序，支持筛选全部 / 未处理 / 按状态过滤），每条清晰显示来源 Agent 名称、工作区、模型/Provider、事件类型、完整摘要或待审批请求详情。
  - 用户可在卡片上直接：**一键批准/拒绝权限**、**一键设为直回目标并在下方输入框直接回复该 Agent**、**标记已处理**、或**跳转原对话**。
  - 页面底部为统一对话区（含值班 Bot 消息流 + 模式切换：**「直回指定对话」** / **「指令值班 Bot」** + **Bot 模型选择器**）。
  - 选择「指令值班 Bot」发话时，插件后台唤醒/续接一个可随时切换 Provider/Model 的专用值班 Agent，将当前所有未处理事件与活跃 Agent 列表作为实时上下文，并赋予其结构化工具（向指定 Agent 发消息、批准/拒绝权限、在工作区新建 Agent 派活），让 Bot 代用户统一答复或指派其他 Agent 继续工作。
- **场景 C（安卓自动切线 + 后台推送 + 主题支持）**：
  - App 启动及每次网络变化时，自动按「家庭 Wi-Fi 提示 + 局域网 `/api/health` 快速探活」决定走局域网地址还是公网地址，失败自动无缝回退另一条路，WebView 加载完整 Paseo Web UI（完整继承用户已安装的 FanFrame 等主题插件）。
  - 前台常驻服务（Foreground Service）用原生 OkHttp WebSocket 连当前活跃地址的 `/ws`，按 Paseo 协议完成 `hello` 认证后订阅 `paseo-watch` 插件的 `watch.events`（同时兜底监听原生 `agent_attention_required` / `agent_permission_request` 并去重），收到需关注事件立刻弹安卓系统通知；点通知拉起 App 并切到 Paseo 界面。

### 2. 验收条目（Given → When → Then）
1. **LAN/WAN 路由**：给定配置了局域网与公网地址 → 局域网 `/api/health` 200 时自动选局域网；局域网不可达时在超时内自动切公网并展示真实路由状态。
2. **零 Token 监控**：给定某 Agent 完成回合 / 触发提问 / 请求权限 / 出错 → 插件自动捕获并生成事件，不自动调用 LLM，前端页面与 WS 订阅即时收到该事件。
3. **单页直回与权限审批**：给定一条未处理事件或待审批权限 → 用户在值班台直接发送回复或点批准/拒绝 → 目标 Agent 真实收到指令或权限决议，事件标记已处理，刷新页面后状态仍在。
4. **值班 Bot 切换模型与派活**：给定用户在值班台切换 Bot 模型并发送指令（如“让某对话继续修测试”）→ 后端按所选模型调用值班 Bot 并执行真实 `sendPrompt` / `resolvePermission` / `createAgent`，回复和动作回显在值班台。
5. **安卓后台通知**：给定前台服务运行中且配置了有效地址/密码 → 插件发出需关注事件 → 手机收到带标题与摘要的原生通知，点击回到 App。

---

## G2：视觉基线与 KFL 规范

- **插件前端路由（Inherit）**：严格沿用 Paseo 现有宿主主题系统（`theme.colors`、`theme.typography` / `theme.radii`），与用户已安装的 `paseo-fanframe`（直角深浅主题）完全融为一体，不覆盖宿主主题，不写死浅/深色值。
- **安卓原生壳路由（Explore · 极简克制暗黑）**：与 FanFrame 深色基调同脉的暗黑微表面体系（无圆角或极克制 2dp 结构线、低饱和炭黑层级 `#0E1012` / `#16191D` / `#22272E`、清晰文字层级 `#ECEFF4` / `#98A2B3`、克制琥珀/青蓝状态色）。
- **强制遵循 KFL 规则**：
  - **INT-2 / INT-3 / INT-3a**：严禁任何点击/聚焦 `outline` 外框、`box-shadow` 光环、伪元素外框或新增装饰性左侧色条/下划线；焦点仅通过既有边框或文字/图标色彩平滑变化表达。
  - **MIN-1 / MIN-2 / MIN-5**：不堆装饰副标题、不编造假指标或假在线绿点、不给无序区块加编号；主要业务动作使用「图标 + 明确动词标签」，紧凑操作（关闭/刷新/复制/折叠）使用图标按钮并配可访问名称；导航保留清晰文字。
  - **ALN / REU / STA**：宽屏（桌面双栏或合理分栏）与紧凑屏（手机 `layout.compact` 单栏堆叠）共享同一套语义组件与间距阶梯；所有状态（连接中/已连接/断开/空队列/保存中/失败）必须来自真实数据源，不伪造成功。
  - **跨端铁律（Paseo 插件）**：`plugin/client/` 只允许使用 React Native 原语（`View`/`Text`/`Pressable`/`ScrollView`/`TextInput`）和 `@getpaseo/plugin/client(/ui)`，禁止任何 DOM/HTML 标签或 `className`/`onClick`。

---

## 模块与文件归属（并行无冲突边界）

| 归属 | 负责方 | 目录/文件 |
|---|---|---|
| 冻结契约 & 联调验收 | Coordinator | `PROJECT.md`、`plugin/paseo-plugin.json`、`plugin/package.json`、`plugin/shared/contracts.ts`、`android/CONTRACT.md` |
| 插件后端 + 安卓核心/网络/推送/构建 | Codex | `plugin/index.server.ts`、`plugin/server/**`、`android/` Gradle 工程、`android/Dockerfile.build`、`android/app/src/main/java/com/paseowatch/{core,network,service}/**`、`android/app/src/main/AndroidManifest.xml` |
| 插件前端 + 安卓 UI（KFL） | KFL Frontend Subagent | `plugin/index.client.tsx`、`plugin/client/**`、`android/app/src/main/java/com/paseowatch/ui/**`、`android/app/src/main/res/**` |

---

## G3 验收记录

- **ENG**：
  - `plugin/`：`npm run typecheck` (`tsc --noEmit`) 与单元测试 `node --test tests/*.test.mjs` 通过，`npm pack --dry-run` 确认包含 `paseo-plugin.json`、`OVERVIEW.md`、`OVERVIEW.zh-CN.md`、`assets/icon.png`、`assets/icon.svg` 等完整产物。
  - `plugin/` 实装：`paseo plugin install ./plugin --id paseo-watch` 成功，`paseo plugin ls` 状态 `running / enabled: yes`。
  - `android/`：Docker 镜像 `android/Dockerfile.build` 跑通 `:app:testDebugUnitTest` 与 `:app:assembleDebug`，产出 `android/app/build/outputs/apk/debug/app-debug.apk`。
- **DATA**：
  - 局域网与远程 `/api/health`、`ws://.../ws` HTTP 101 升级、官方 Relay E2EE（`Noise_NK_25519_ChaChaPoly_SHA256` / `crypto_box`）及 Paseo `hello` 鉴权握手按契约对齐。
  - 实机插件数据：在 Paseo Web UI 中读取真实 `watch.get-state` 与 `watch.events` 订阅保持活跃。
- **FLOW**：
  - 桌面 Paseo Web UI 实测插件待关注页、原生观星 Bot 切换与设定、直回目标对话切换与媒体预览。
- **VIS**：
  - 遵循 KFL Inherit 基线（与 FanFrame 浅/深色炭灰与紫罗兰色调一致、零焦点外框），需在实机安装 APK 及桌面 Paseo UI 中目视核对。
