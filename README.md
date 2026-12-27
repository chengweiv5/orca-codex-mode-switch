# Codex 模型源切换

> 本插件只影响本机 Codex 新会话，不影响 devbox 上的 Pi。

在 Orca 底部状态栏提供三个直接切换按钮：

- `ChatGPT Plus`：`model_provider = "openai"`，不加载自定义模型目录。
- `Ark Agent Plan`：`model_provider = "arkcli-agent-plan"`，只加载
  `config.models.ark-agent-plan.json` 中的 13 个 Ark 模型。
- `Fakemodel`：`model_provider = "fakemodel"`，只加载
  `config.models.fakemodel.json` 中的 5 个 Fakemodel 模型。

当前生效的按钮使用绿色选中态，其余按钮为中性色。

切换时会同时更新：

- `~/.codex/config.toml` 顶层的 `model`、`model_provider` 和
  `model_catalog_json`。
- Orca 本机 Codex 新对话的默认模型 `nativeChatSessionOptions.codex.interactive.model`。

其余配置和每个模型的 reasoning 设置保持不变。每个 profile 的默认模型保存在
`~/.codex/orca-codex-mode.json` 的 `modes.<profile>.model`，当前分别是：

- `chatgpt`：`gpt-6.3-astra`
- `ark`：`deepseek-v4.1-flash-1214`
- `fakemodel`：`gpt-high`

每次切换前会把当前配置备份到 `~/.codex/orca-codex-mode-backups/`。切换后先刷新
Orca 的模型列表，再同步默认模型；已经打开的对话不会被中断，仅本机 Codex 新会话生效，
不影响 devbox Pi。

终端备用命令：

```sh
orca-codex-mode status
orca-codex-mode chatgpt
orca-codex-mode ark
orca-codex-mode fakemodel
orca-codex-mode toggle
```
