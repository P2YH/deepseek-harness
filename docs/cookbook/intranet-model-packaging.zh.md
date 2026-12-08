# 内网模型打包与配置

[English](intranet-model-packaging.md) | 中文

## 摘要

Windows 内网桌面版通过 pi-ai 适配器内置地研院 `qwen4`。部署文件可在首次启动时提供密钥。

## 目录

- [接口](#endpoints)
- [打包](#packaging)
- [安装与升级](#installation-and-upgrades)
- [验收](#verification)
- [开发备注](#dev-note)

<a id="endpoints"></a>

## 接口

适配器会在下表的 Base URL 后追加 `/chat/completions`。保留地研院的 `/openai/v1` 前缀和精确模型 ID。

| 字段 | 地研院 |
| --- | --- |
| Provider ID | `dizhi` |
| 显示名称 | `qwen4` |
| 模型 ID | `gen-studio-Qwen3.6-27B-ygNP` |
| Base URL | `http://10.76.22.59/openai/v1` |
| 凭据引用 | `DIZHI_API_KEY` |
| 输出限制字段 | `max_tokens` |
| 思考参数 | `chat_template_kwargs.enable_thinking`（默认 `false`） |
| 输入声明 | 文本 |

地研院使用 `openai-completions` 和 Bearer 认证，沿用适配器的上下文和输出默认值。SDK 可根据剩余上下文调整输出额度。

<a id="packaging"></a>

## 打包

按[桌面版打包步骤](../../apps/desktop/README.zh.md#release-versions)操作，在构建配置中设置 `DSH_DISTRIBUTION_MODE=intranet`。[Web bundle patch](../../packages/bundle/web-app/cordis.patch.yml)负责这些内网 provider 默认配置。检查 prepared runtime 和最终 ASAR 包含更新后的 patch 与官方适配器。修改开发机 Profile 不会更新安装器。

内网模式默认地研院。已有 Profile 保存的选择优先。

小铀助手安装包要求提供私有部署文件。其他内网桌面版构建可选用密钥预置。

### 可选的部署密钥

在 `apps/desktop/.env.windows` 中设置 `DSH_DESKTOP_INTRANET_MODEL_KEYS_FILE`，指向源码目录以外的私有 JSON 文件。相对路径以 `apps/desktop` 为基准。用部署的 Bearer 密钥替换示例值。

```json
{"version":1,"refs":{"DIZHI_API_KEY":"deployment-dizhi-key"}}
```

部署文件即使包含核智旧条目，安装包也只携带地研院密钥。桌面版启动 Host 前，将缺失或为空的 `DIZHI_API_KEY` 补入 `$DSH_HOME/.env`。已有非空 home 值、Profile 的 dotenv 值、已保存的凭据以及继承的进程凭据优先。安装包包含可提取的凭据，供内部分发。

<a id="installation-and-upgrades"></a>

## 安装与升级

目标环境需要兼容的桌面运行时，并能访问所选内网服务。模型配置与评审插件、Team 的启用分别操作。

1. 完全退出桌面版，备份 `$DSH_HOME/profiles/desktop/cordis.patch.yml`。默认 Harness home 为当前用户的 `.dsh` 目录。
2. 如果 Profile 覆盖了 `llm-pi-ai.config.providers`，可用下方配置更新 `dizhi`。要使用单一内置模型，从覆盖配置中移除 `hezhi-dsv4`，并保留仍需使用的自定义 provider。
3. 如果 `agent-default-model` 指向已移除的 `hezhi-dsv4`，删除该覆盖以继承内置默认值，或设为 `provider: dizhi` 和 `model: gen-studio-Qwen3.6-27B-ygNP`。
4. 启动桌面版，在“设置 → 模型”确认凭据状态。未预置部署凭据的安装可在此填写地研院密钥。
5. 重启桌面版，在新建会话中检查模型。已有会话保留显式选择；需要时在该会话的模型选择器中切换。

覆盖安装保留 Profile 的覆盖配置。全新安装首次启动时可以直接使用预置密钥。

要让地质继承官方适配器默认值，需从 Profile 覆盖配置中的该模型删除原有临时 `contextWindow: 32768` 与 `maxTokens: 8192` 字段。不修改适配器常量或剩余上下文计算。日志中标记为适配器默认值的字段会在下次请求重新解析；显式 Agent 与 Session 输出设置仍优先。

Qwen 还需同时合并下方 `compat.thinkingFormat: qwen-chat-template` 与模型的 `reasoningEfforts`。没有声明思考能力和请求格式时，仅设置 provider 的 `reasoning: 'off'` 不会发送关闭思考的参数。关闭时发送 `enable_thinking: false`，显式选择高时发送 `true`。网关和模型服务必须支持此 chat-template 参数；已有会话若显式开启了思考，需在该会话选择关闭。

将下面不含密钥的示例合并到目标 Profile：

```yaml
- id: llm-pi-ai
  config:
    providers:
      dizhi:
        displayName: 地研院
        api: openai-completions
        baseURL: http://10.76.22.59/openai/v1
        apiKeyEnv: DIZHI_API_KEY
        reasoning: 'off'
        compat:
          supportsStore: false
          supportsDeveloperRole: false
          supportsReasoningEffort: false
          supportsUsageInStreaming: false
          maxTokensField: max_tokens
          thinkingFormat: qwen-chat-template
        models:
          - id: gen-studio-Qwen3.6-27B-ygNP
            name: qwen4
            input: [text]
            reasoningEfforts: { off: null, high: high }
- id: agent-default-model
  config:
    provider: dizhi
    model: gen-studio-Qwen3.6-27B-ygNP
    reasoningEffort: 'off'
```

<a id="verification"></a>

## 验收

核验目标机器的网络路由，在设置中确认凭据已配置，并在模型选择器中确认显示 `qwen4`。

```powershell
Test-NetConnection -ComputerName 10.76.22.59 -Port 80
```

用合成文本对话验证认证和流式回复，通过真实 Team 评审验证工具调用。地研院仅声明文本输入。核读图片、扫描页和电子表格渲染前需另测视觉能力。未核验的文档部分保持 `UNVERIFIED`。

将 Qwen 思考设为关闭，确认实际请求带有 `chat_template_kwargs.enable_thinking: false`，并通过 PPT 内容稿或 SVG 任务确认出现正文或工具操作。如果仍然只输出思考、没有正文和工具操作就达到输出上限，需先核验服务端是否执行该开关，再重试任务。仅新建会话不会改变 provider 配置。

遇到 401 或 403 时检查密钥与网关权限。遇到 404 时检查 Base URL 前缀及模型 ID。遇到输出限制错误时检查 `max_tokens`。

本地模拟 HTTP 和隔离网页快照覆盖配置与首次使用。真实推理、流式输出和工具调用需要能访问内网端点。

<a id="dev-note"></a>

## 开发备注

无。
