<!-- starcode:context-document
{"schemaVersion":1,"id":"cross-host-media-and-security","title":"跨主机媒体分片拉取、安全边界与权限审批门禁契约","applicability":{"modules":["media","peer-rpc","permissions","security"],"paths":["plugin/server/media.ts","plugin/server/peer-rpc.ts","plugin/server/actions.ts","plugin/shared/media.ts","plugin/shared/richContent.ts","plugin/client/WatchMediaBlock.tsx","plugin/shared/questions.ts"]},"dependsOn":["paseo-watch-overview","attention-state-machine"],"sections":[{"id":"security-boundaries","title":"路径安全、凭据隔离与权限审批红线","global":true},{"id":"cross-host-media-protocol","title":"跨主机媒体发现、512 KiB 分片拉取与缓存管理","global":false},{"id":"client-preview-and-downloads","title":"客户端 6 类媒体预览、Blob 加载与一键下载","global":false},{"id":"permission-proposal-and-questions","title":"权限提案门禁、提问隔离与附件直传限制","global":false}]}
-->
<!-- starcode:section security-boundaries -->
# 路径安全、凭据隔离与权限审批红线

1. **发现线索不等于读取授权**：`watch_list_media` 与 `parseMediaReferences()` 仅作只读线索提取，严禁自动触发文件读取或远端拉取；自动转发卡片与事件卡片中的媒体块必须由用户显式点击加载后才发起 `watch.media.inspect` / `watch.media.chunk` 或 `watch.media.fetch`。
2. **强制敏感目录拦截（不可关闭）**：`assertPublicPath()`（`plugin/server/media.ts`）对路径与 `realpath` 解析结果均强制拒绝凭据、密钥、私密配置及浏览器存储目录（含 `.ssh`、`.gnupg`、`.aws`、`.azure`、`.kube`、`.docker`、`.git`、`.codex`、`.agents`、`.claude`、`.gemini`、`.opencode`、`.config`、`.paseo`、`.env*`、`.npmrc`、`*.pem`/`*.key`/`*.p12`/`*.pfx`/`*.kdbx`/`*.keystore`、`id_rsa`/`id_ed25519` 及凭据关键词文件）。即便主机设置显式启用了 `mediaAllowAllPaths: true`，该敏感拦截仍始终生效。
3. **路径规范化与 TOCTOU 防护**：
   - `normalizeMediaPath()` 拒绝网络路径（UNC / `//`）、带主机名的 `file://` URL、NUL 字符与 NTFS 备用数据流。
   - 默认仅允许访问来源对话工作区（`agent.cwd`）及宿主设置 `mediaExtraAllowedDirs` 内的规范化真实路径。
   - 打开文件句柄后必须再次核验 `realpath(path) === file` 以及 `stat` 的 `(ino, dev)` 与分片 `version`（`${size}:${mtimeMs}:${ino}`），阻断授权与读取窗口期内的符号链接调包或文件篡改。
4. **凭据零泄漏**：`plugin/server/peer-rpc.ts` 仅在本机与守护进程握手时读取 `<PASEO_HOME>/paseo.pid` 与 `<PASEO_HOME>/local-credential`，认证凭据绝不进入工具返回值、HTTP 响应或日志；缓存 HTTP 端点仅绑定 `127.0.0.1` 随机端口并要求匹配 32 字节随机十六进制能力路径段。
5. **权限审批默认人类确认门禁**：宿主设置 `botCanResolvePermissions` 默认为 `false`。未显式开启前，观星 Bot（及其单次委派子代理）调用 `watch_resolve_permission` 只能在待关注卡片写入 `permission.botProposal` 建议（`allow` / `deny` + `reason`），禁止直接调用 `respondToPermission` 放行工具或命令；且在全部异步准备完成后、真正写入前必须再次复读该开关。

<!-- starcode:section cross-host-media-protocol -->
# 跨主机媒体发现、512 KiB 分片拉取与缓存管理

## 发现与拉取链路

1. **路径线索发现（`watch_list_media`）**：
   - 优先从 `eventId` 对应事件正文解析 `fanframe-media` / `dsh-media` 块，或读取目标本机/远端对话尾部时间线（默认 30 条，上限 100 条），提取 `assistant_message` 媒体块、`fanframe-rich-message` 媒体段、已知 `attachments` 与 `read`/`write`/`edit` 工具的 `filePath`（不遍历任意工具输出对象），经 `assertPublicPath()` 过滤后最多返回 100 条线索。
2. **零外部依赖的跨主机传输（`plugin/server/peer-rpc.ts`）**：
   - 远端拉取不执行远端 shell 命令，而是由本机服务端基于 Node 内置 `WebSocket` 直连本机 Paseo loopback `/ws` 端点，使用 `hosts.route.open.request` 建立到目标 `serverId` 的已认证宿主路由，在路由内调用对端观星台的 `watch.media.inspect` 与 `watch.media.chunk`。
   - 二进制分片通过 Paseo 协议帧解码：外层宿主路由帧（操作码 `0x30` + 2 字节大端 `routeId` 长度 + `routeId` + 负载），内层插件二进制输出帧（操作码 `0x21` + 1 字节 `requestId` 长度 + `requestId` + 独立拷贝的 `Uint8Array` 负载），避免持有整块 WebSocket 接收缓冲。
   - 对端需安装支持媒体分片协议的观星台并保持在线；旧版缺少 `watch.media.inspect` 时明确报错。
3. **分片并发、合并与重试（`WatchMedia.fetch`）**：
   - 分片大小固定上限 `CHUNK_BYTES = 512 KiB`（`524,288` 字节）；单分片超时 `10s`，单次传输总超时 `120s`，瞬时网络错误最多重试 2 次（退避后重连，已落盘临时分片保留）。
   - 并发传输槽位受 `NetworkBudget(2, 16, 5000)` 管控；相同 `(serverId, agentId, eventId, path)` 请求复用同一在途 `job`，支持通过 `watch.media.cancel` 凭 `transferId` 中止并清理已取消消费者；所有消费者退出时自动中止上游传输。

## 受控缓存与 loopback 端点

- **缓存位置**：`<PASEO_HOME>/paseo-watch-bot/media-cache/`，每份缓存由 `<uuid>.<ext>` 数据文件与 `<uuid>.<ext>.json` 元数据组成（写入期使用 `<uuid>.<ext>.part`、`0o600` 权限，全部校验完成后原子 `rename`）。
- **容量与过期**：
  - 单文件上限：`128 MiB`（`MEDIA_LIMIT`）；纯文本类上限 `2 MiB`。
  - 缓存总容量：`512 MiB`（`CACHE_LIMIT`），启动、入库前预留与每 60 秒定时清理过期、最旧及孤立/中断 `.part` 文件。
  - 缓存有效期：`24 小时`（`CACHE_TTL`），过期后访问报错要求重新获取。
- **支持的文件类型（共 6 类）**：
  - `image`：`png`、`jpg`、`jpeg`、`webp`、`gif`、`bmp`、`avif`
  - `video`：`mp4`、`webm`、`mov`、`m4v`
  - `audio`：`mp3`、`wav`、`ogg`、`m4a`、`flac`
  - `pdf`：`pdf`
  - `text`：`txt`、`md`、`json`、`csv`、`tsv`、`log`、`yaml`、`yml`、`xml`
  - `file`：`zip`、`docx`、`xlsx`（按 `application/octet-stream` 提供安全下载）
- **返回格式与 HTTP 端点**：
  - `watch_fetch_media` 返回本机缓存路径、媒体元信息、仅监听 `127.0.0.1` 的 `localUrl`（支持 GET/HEAD/Range）及可直接粘贴到回复中的 `fanframe-media` 代码块（`{"path":"<cached-path>","title":"<title>"}`，同时兼容 `dsh-media`）。
  - Web 与 Android 客户端不直接请求主机的 `127.0.0.1` 地址，而是经认证 RPC（`watch.media.inspect` + `watch.media.chunk`，旧客户端兼容 `watch.read-media` <= 20 MiB）分片拉取并在浏览器/WebView 本地创建 Blob URL。

<!-- starcode:section client-preview-and-downloads -->
# 客户端 6 类媒体预览、Blob 加载与一键下载

由 `plugin/client/WatchMediaBlock.tsx` 与 `plugin/client/web.ts` 协同实现：

- **全 6 类预览与下载**：
  - `image`：内联缩略图 + 全屏放大灯箱（支持缩放与灯箱内一键下载）。
  - `video` / `audio`：原生控件播放与进度拖动 + 一键下载。
  - `pdf`：本地 Blob 嵌入预览 + 一键下载。
  - `text`：纯文本渲染前 `64 KiB` 预览 + 完整文件一键下载。
  - `file`（`zip` / `docx` / `xlsx`）：清晰文件元信息条 + 一键下载。
- **转发卡片按需加载**：事件卡片与 `watch-forward` 卡片中的媒体引用默认仅展示占位与「加载 / 加载并下载」入口，避免未授权自动拉取；卡片折叠卸载时自动调用 `revokeWebBlobUrl()` 回收内存。
- **Android WebView 下载桥接**：配合 `android/app/src/main/assets/web-downloads.js`、`WebDownloads.kt` 与 `HttpDownloadManager.kt`，将 Web Blob 与文件下载桥接为原生下载保存。

<!-- starcode:section permission-proposal-and-questions -->
# 权限提案门禁、提问隔离与附件直传限制

## 权限审批与提案流程（`plugin/server/actions.ts`）

- **用户卡片审批（`watch.resolve-permission`）**：校验 `eventId`、`agentId`、`requestId` 一致性，禁止经权限接口处理实时提问请求；远端审批先订阅目标时间线确认 `permission_resolved` 事件再提交决议，防止仅凭 WebSocket 帧确认误判成功；若其他客户端抢先决议且结果不同，明确报错返回实际决定。
- **Bot 权限提案（`fromBot === true`）**：
  - 当 `botCanResolvePermissions === false` 时，写入 `permission.botProposal: { decision, reason?, proposedAt }` 到对应待关注卡片（若卡片尚未由钩子建档则即时补建），返回 `executed: false, status: "blocked"` 提示等待人工点击确认。
  - 当 `botCanResolvePermissions === true` 时，才执行真实 `respondToPermission` 并在网络确认不明时置为 `stalled` 提醒核对原对话。

## 实时提问与权限严格隔离（`plugin/shared/questions.ts`）

- `isQuestionRequest()` 仅在 `detail.type` 为空、`plain_text` 或 `unknown`，且满足 `kind === "question"`、工具名匹配 `request_user_input(_async)` 或无 `kind` 但输入含 `questions` 数组时判为提问，防止高危命令工具伪装成提问绕过审批。
- `Actions.answerQuestion()` 在提交前刷新 `pendingPermissions`，若题目已变更或失效则拒绝提交。关注列表、对话卡和 Bot 都按题目 ID 填答。提交到 Claude 的 `AskUserQuestion` 时，服务端按实时题目全文生成 `updatedInput.answers` 的键，避免把表单序号或重名标题发给 Claude。Codex 沿用题目 ID。收到匹配的处理回执后才确认回答成功。

## 待关注直回附件限制（`plugin/server/actions.ts`）

- 单张图片上限 `10 MiB`（最多 8 张），单个文本附件上限 `512 KiB`，单个二进制附件上限 `15 MiB`（最多 8 个文件），单次总附件上限 `25 MiB`；全部在落盘前完成预校验。
- 远端主机暂不支持直传二进制附件（支持图片与文本/代码文件），本机二进制附件暂存于 `<PASEO_HOME>/paseo-watch-uploads/`（`0o600` 权限、24 小时自动清理），非 `ACK_UNCERTAIN` 失败自动回滚删除临时文件。
- 直回模式仅支持 `steer`（插话）或 `interrupt`（打断），`queue` 仅允许本机观星 Bot 发起。
