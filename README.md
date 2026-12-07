<p align="center">
  <img src="plugin/assets/icon.png" alt="Stargaze Logo" width="96" />
</p>

<h1 align="center">观星台 · Stargaze (paseo-watch)</h1>

<p align="center">
  零 Token 消耗的多主机 Paseo 对话监控插件 + 支持官方 Relay 与局域网自动切线的 Android 伴侣端
</p>

---

## 核心特性

- **零消耗值班监控**：基于 Paseo 生命周期钩子程序性监听本机与远端主机 Agent 的**权限审批 / 等待回答 / 执行出错 / 回合完成**，平时不调用 LLM。
- **统一待关注队列 & 原生观星 Bot**：支持在「待关注」视图一键批准/拒绝权限、直回指定对话（插话 / 打断），或交由可自由切换模型的原生观星 Bot 异步派活与定时巡检。
- **官方 Relay + 局域网自动切线**：Android 端原生支持 Paseo 官方 Relay 配对链接（端到端加密 `Noise_NK` + `app.paseo.sh`）与局域网直连，网络变化时自动探活切换，也可自定义公网反代地址。
- **隐私安全的后台推送**：Android 前台常驻服务实时接收事件并弹出通知；**通知仅显示状态、对话标题与主机名称**，不暴露回复正文。
- **顶部多主机实时状态栏 & 主题继承**：完整加载 Paseo Web UI 与已安装的主题插件（如 FanFrame），顶部实时显示各主机运行/提问/审批/出错计数。

## 界面预览

![观星台桌面分栏工作区 — 原生星台对话与待关注侧栏协同](plugin/assets/preview-queue.png)

![定时巡检与跨主机待回答问题卡片](plugin/assets/preview-patrol.png)

## 目录结构

- `plugin/` — Paseo 插件（`paseo-watch`），含服务端钩子、Bot 工具、React Native UI 与 Logo 资源（`assets/icon.png`）。
- `android/` — 原生 Android（Kotlin + WebView + OkHttp Relay E2EE）工程与 Docker 一键构建脚本。

## 快速开始

### 1. 安装 Paseo 插件

```bash
# 从 GitHub 安装
paseo plugin install AngleNaris/paseo-watch:plugin --id paseo-watch

# 或从本地源码目录安装
paseo plugin install ./plugin --id paseo-watch
```

安装后在 Paseo 侧边栏打开 **观星台** 即可使用；可在 **设置 -> 插件 -> 观星台** 调整事件过滤、Bot 默认模型与媒体目录权限。

### 2. 配置 Android 伴侣端（推荐官方 Relay）

1. 在运行 Paseo Daemon 的主机上生成官方 Relay 配对链接：
   ```bash
   paseo pair --relay
   ```
2. 安装并打开观星台 Android APP，进入右上角 **设置**：
   - **远程连接方式** 选择 **官方 Relay**（默认），将 `https://app.paseo.sh/#offer=...` 或 `relay://...` 配对链接粘贴到 **Relay 配对链接**。
   - 如需回家自动走内网直连，可同时填写 **局域网地址**（如 `http://192.168.1.100:6767`）；若使用自建反向代理，可切换为 **自定义地址**。
   - 若主机开启了访问密码，填写 **主机访问密码**，点击 **测试连接** 验证后 **保存配置**。

## 从源码构建与验证

### 插件检查与测试

```bash
cd plugin
npm install
npm run typecheck
node --test tests/*.test.mjs
```

### Android APK 构建（无需本机安装 Android SDK）

```bash
# 仅构建 Debug APK
docker build -f android/Dockerfile.build --output type=local,dest=android/app/build/outputs/apk/debug android
```

输出产物位于 `android/app/build/outputs/apk/debug/app-debug.apk`，通过 USB 调试安装：

```bash
adb install -r android/app/build/outputs/apk/debug/app-debug.apk
```

## 数据与隐私说明

- 插件事件流、巡检计划与持久化记忆仅保存在本机 `~/.paseo/paseo-watch-state.json`。
- Android 端通过官方 Relay 连接时遵循 Paseo 端到端加密（`Noise_NK_25519_ChaChaPoly_SHA256` / `crypto_box`），主机密码仅存于本机应用私有存储。
- Android 通知栏仅输出事件状态、对话标题与主机名，不携带对话或回复正文内容。

## 从其他对话获取媒体与文件

向观星 Bot 请求查看指定对话的文件。Bot 先用 `watch_list_media({agentId, serverId?, eventId?, limit?})` 列出近期媒体块、已知附件或文件工具记录的路径线索，再用 `watch_fetch_media({path, agentId?, serverId?, eventId?})` 获取用户请求或已授权任务所需的具体文件。传 `eventId` 时可继承来源主机与对话；`serverId` 省略或填写本机 ID 表示本机。

获取工具返回本机缓存绝对路径、类型、大小和 `block`。Bot 将 `block` 原样放入回复，即可内联显示：

````text
```fanframe-media
{"path":"C:/absolute/path/to/media-cache/example.mp4","title":"任务视频"}
```
````

`dsh-media` 使用同一格式。图片支持缩略图与放大灯箱；音视频使用原生控件播放、拖动；PDF 使用本地 Blob 嵌入；文本以纯文本显示前 64 KiB；图片、视频、音频、PDF、文本与 zip/docx/xlsx 全 6 类媒体均提供一键下载按钮（含图片灯箱下载与转发卡片「加载并下载」）。自动转发或事件卡片中的文件必须点按加载后才读取。

远端需要安装同版观星台并保持在线，且对端目录权限允许读取目标文件；旧版缺少 `watch.media.inspect` 时会明确报错。文件通过现有 Paseo relay/host route 以 512 KiB 分片传输，不执行远端 shell 命令；服务端传输适配器直接基于 Node 内置 WebSocket 复用 Paseo host-route 协议，零外部包依赖，认证凭据仅供本机握手，不进入工具返回值。

缓存位于 `<PASEO_HOME>/paseo-watch-bot/media-cache`，单文件最多 128 MiB（文本 2 MiB）、总容量 512 MiB，24 小时过期，并定期清理过期、最旧及中断文件。服务端提供带随机能力令牌、仅监听 loopback 的 HTTP GET/HEAD/Range 缓存端点；Web 与 Android 经认证 RPC 获取分片后创建 Blob，避免把主机的 localhost 地址当成手机地址。

文件默认限于来源对话工作区或设置中的额外目录。规范化与 `realpath` 检查拦截越界和符号链接，凭据/私密目录拦截始终生效，包括开启全路径访问时。发现路径只提供线索，不构成读取授权。
