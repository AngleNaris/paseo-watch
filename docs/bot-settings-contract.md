# AGY 设置页对接

契约从 `plugin/shared/contracts.ts` 导入，通过 `useRpc` 调用。模型池只约束观星 Bot 创建新 Agent 的操作，本机、远端、项目对话和内部子代理共用同一份配置。Bot 自身的模型与派发权限模式继续使用原有配置。

## 读取与保存

| RPC / 导出 | 输入 | 返回 |
| --- | --- | --- |
| `watch.get-bot-settings` / `getBotSettingsRpc` | `{ includeProviders?: boolean, serverId?: string \| null }` | `{ pool: DispatchPool, persona: string, providers: ProviderOption[] }` |
| `watch.save-dispatch-pool` / `saveDispatchPoolRpc` | `{ pool: DispatchPool }` | `{ pool: DispatchPool }`，为成功落盘的完整配置 |
| `watch.save-bot-persona` / `saveBotPersonaRpc` | `{ persona: string, recreateBot?: boolean }`；同时更改 Bot 模型时可附 `provider, model, modeId, thinkingOptionId` | `{ ok, botStatus, workspaceId, botAgentId, error? }`，ID 可为 `null` |

打开页面时用 `{}` 即可回显模型池和有效人格，此时 `providers` 是空数组。读取目录时传 `{ includeProviders: true }`；浏览远端时加目标 `serverId`。主机参数只切换目录，模型池保存到当前观星台。目录查询或模型池保存失败会抛出 RPC 错误，UI 应保留草稿。多人或多窗口同时保存时，以服务端最后一次成功写入的整份模型池为准。

```ts
type ProviderOption = {
  id: string
  label: string
  available: boolean
  models: { id: string; label: string; thinkingOptions?: string[] }[]
  modes: { id: string; label: string }[]
}

type DispatchPool = "all" | {
  provider: string
  model?: string
  thinkingOptionId?: string
}[]
```

只提供 `available === true` 的 Provider 作为可选项。目录中的模型已过滤不可选项。模型的 `thinkingOptions` 是可直接提交的等级 ID，缺失或为空时隐藏等级选择；`modes` 是权限模式。已保存但当前主机缺少的条目仍随 `pool` 原样返回，刷新目录时应保留。

## 模型池编码

| 设置页选择 | `pool` 示例 | 派发结果 |
| --- | --- | --- |
| Bot 自主决定／清空 | `[]` | 默认值；沿用旧派发的 Provider 和模型回退行为 |
| 全局全选 | `"all"` | 所有目标主机可用的组合，派发时核验目录 |
| 某 Provider 全选 | `[{ "provider": "codex" }]` | 该 Provider 的所有模型及等级 |
| 某模型全选等级 | `[{ "provider": "codex", "model": "A" }]` | 该模型支持的全部等级，可使用模型默认等级 |
| 锁定一个组合 | `[{ "provider": "codex", "model": "A", "thinkingOptionId": "high" }]` | 省略参数或只填写相符字段，均补齐到唯一组合 |
| 多选白名单 | `[{ "provider": "codex", "model": "A", "thinkingOptionId": "high" }, { "provider": "other", "model": "B" }]` | 逐条匹配，跨条目拼接会被拒绝。部分输入能唯一确定时自动补齐，存在歧义时要求 Bot 明确选择 |

示例中的模型、等级与 Provider ID 应替换为目录返回值。省略字段表示该层全选；不要发送空字符串、单独的等级或字面量星号。每次保存提交整个数组或 `"all"`，包括清空操作。

工具 `watch_dispatch_new_agent` 接受可选字符串 `thinkingOptionId`。越界或失效的选择会在创建会话和发送首条消息前被拒绝。目标模型公布了思考等级时，不支持的档位会返回可选值。慢请求仍可先返回 `accepting`，随后通过派发回执报告结果。自主模式下，若 Provider 未公布等级目录，显式指定的等级可透传给 Provider。白名单和全选模式会核验目标主机实际公布的选项。设置页会列出模型允许全部等级时的可选档位。

Bot 打开会话时收到模型池说明和本机档位目录。已打开的会话可通过 `watch_list_attention` 查询 `structuredContent.dispatchPool` 和 `structuredContent.dispatchCatalog`。后者仅列出本机可用且池内允许的组合，按远端主机筛选时省略。远端派发在目标主机校验。

## 人格回显

用 `getBotSettingsRpc` 返回的 `persona` 初始化编辑器，包括空字符串、换行和首尾空白。它与 `watch.get-state.botStatus.persona`、`bot_status` 事件使用同一有效值。异步读取完成后再初始化输入框，避免仅在挂载时读取 `initialValue` 的控件锁住空值；后台刷新时保留正在编辑的草稿。

编辑人格时单独调用 `saveBotPersonaRpc`，并以响应的 `botStatus.persona` 回显。调用已有的宿主设置整表保存时保留原始 `settings.values.botPersona`。宿主字段仍兼容旧设置页，主动更改它会替代面板人格。仅保存人格使用默认的 `recreateBot: false`；需要立即在新会话中应用时传 `true`。该 RPC 会确保 Bot 会话存在，重建或创建失败可在持久化之后发生；遇到 `ok: false` 时展示 `error` 并回读有效人格。
