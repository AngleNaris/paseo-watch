# Paseo Watch（观星台 · Stargaze）— 项目事实入口

本仓库包含 Paseo 多主机值班与异步调度插件（`plugin/`）及原生 Android 伴侣壳（`android/`）。为适配 Starcode 声明式上下文索引与治理规范，项目唯一权威总览与模块契约统一维护在 `docs/` 下，当前版本与待办维护在 `PROGRESS.md`；本文件仅作根目录快捷导航入口，不另建平行任务或验收状态。

## 唯一事实源与权威文档导航

- **项目总览与全局红线（唯一事实入口）**：[docs/PROJECT.md](docs/PROJECT.md)（Starcode 声明 ID：`document:paseo-watch-overview`）
  - 涵盖项目定位、前后端与 11 个 `watch_*` MCP 工具架构、零 `node_modules` Store 运行时边界红线、测试与构建命令、KFL 视觉与交互基线。
- **当前真实进度与验证基线**：[PROGRESS.md](PROGRESS.md)
  - 记录 v0.1.9 双标签、验证证据与 Starcode 接管待办。
- **核心模块规格与契约（Starcode 声明式文档）**：
  - [docs/modules/attention-state-machine.md](docs/modules/attention-state-machine.md)（`document:attention-state-machine`）：事件收集、待关注状态机、非阻塞回合完成自动收敛、防风暴与原子存储。
  - [docs/modules/bot-dispatch-and-pool.md](docs/modules/bot-dispatch-and-pool.md)（`document:bot-dispatch-and-pool`）：观星 Bot 异步派发、模型池白名单、`thinkingOptionId` 校验、人格回显与记忆巡检。
  - [docs/modules/cross-host-media-and-security.md](docs/modules/cross-host-media-and-security.md)（`document:cross-host-media-and-security`）：跨主机 512 KiB 媒体分片传输、缓存与路径拦截边界、6 类媒体预览下载与权限审批门禁。
  - [docs/modules/client-ui-and-cards.md](docs/modules/client-ui-and-cards.md)（`document:client-ui-and-cards`）：插件前端页面与分栏路由、36px 顶栏对齐、设置页重构、7 类 32px 默认收起卡片与 Android 伴侣衔接。
- **既有专项接口契约（无损复用）**：
  - [docs/bot-settings-contract.md](docs/bot-settings-contract.md)：观星 Bot 设置页与模型池 / 人格回显 RPC 专项契约。
  - [android/CONTRACT.md](android/CONTRACT.md)：Android 端 `com.paseowatch` Core/Network/Service 与 UI 层 Kotlin 冻结契约。
  - [README.md](README.md)、[plugin/OVERVIEW.zh-CN.md](plugin/OVERVIEW.zh-CN.md)、[plugin/OVERVIEW.md](plugin/OVERVIEW.md)：面向安装与日常使用的公开说明。

## 治理与开发流程衔接

- 接入 Starcode 后，受管任务的 TaskRef、需求、绑定模块计划（`docs/<module>.md`）、范围（scope）与验收账本均以 Starcode 公共 CLI 为唯一权威，不手改 `.starcode/` 目录。
- 涉及界面改动的任务默认沿 `develop-with-visual-spec` 的 `inherit` 路由推进，遵守 [docs/PROJECT.md](docs/PROJECT.md) 中的 KFL 视觉基线与全组件真实验收门禁。
