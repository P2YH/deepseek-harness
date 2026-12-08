# Intranet model packaging and configuration

English | [中文](intranet-model-packaging.zh.md)

## Summary

Intranet Windows Desktop ships the Dizhi `qwen4` model through the pi-ai adapter. A private deployment file supplies its credential on first launch.

## Table of Contents

- [Endpoints](#endpoints)
- [Packaging](#packaging)
- [Installation and upgrades](#installation-and-upgrades)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="endpoints"></a>

## Endpoints

Use the Base URL below, without appending `/chat/completions` in configuration. The adapter adds that suffix. Preserve the Dizhi `/openai/v1` prefix and the exact model ID.

| Field | Dizhi |
| --- | --- |
| Provider ID | `dizhi` |
| Display name | `qwen4` |
| Model ID | `gen-studio-Qwen3.6-27B-ygNP` |
| Base URL | `http://10.76.22.59/openai/v1` |
| Credential reference | `DIZHI_API_KEY` |
| Output-limit field | `max_tokens` |
| Thinking parameter | `chat_template_kwargs.enable_thinking` (default `false`) |
| Declared input | Text |

Dizhi uses `openai-completions` and Bearer authentication. It inherits the adapter's context and output defaults, subject to the SDK's remaining-context calculation.

<a id="packaging"></a>

## Packaging

Follow the [Desktop packaging procedure](../../apps/desktop/README.md#release-versions) with `DSH_DISTRIBUTION_MODE=intranet` in the build configuration. The [Web bundle patch](../../packages/bundle/web-app/cordis.patch.yml) owns these intranet provider defaults. Verify that the prepared runtime and final ASAR include its updated patch and the official adapter. A developer Profile edit does not update an installer.

The source composition defaults to Dizhi in intranet mode. An existing Profile's saved selection still takes precedence.

The Xiaoyou installer requires a private deployment file. Other intranet Desktop builds can opt in to credential provisioning.

### Optional deployment keys

Set `DSH_DESKTOP_INTRANET_MODEL_KEYS_FILE` in `apps/desktop/.env.windows` to a private JSON file outside the source tree. Relative paths resolve against `apps/desktop`. Use the deployment's Bearer credential in place of the example value.

```json
{"version":1,"refs":{"DIZHI_API_KEY":"deployment-dizhi-key"}}
```

The installer carries the Dizhi credential, including when the deployment file also contains legacy Hezhi entries. On startup, Desktop fills an absent or empty `DIZHI_API_KEY` in `$DSH_HOME/.env` before starting the Host. Existing nonempty home values, Profile dotenv values, saved credentials and inherited process credentials take precedence. The installer contains an extractable credential for internal distribution.

<a id="installation-and-upgrades"></a>

## Installation and upgrades

The target needs a compatible Desktop runtime and network access to the selected internal service. Configure models independently from enabling the review plugin and Team.

1. Fully quit Desktop and back up `$DSH_HOME/profiles/desktop/cordis.patch.yml`. The default Harness home is the current user's `.dsh` directory.
2. A Profile that overrides `llm-pi-ai.config.providers` can use the configuration below for `dizhi`. Remove the `hezhi-dsv4` entry to adopt the single built-in provider. Keep any separately managed provider entries you still use.
3. If `agent-default-model` points to the retired `hezhi-dsv4` preset, remove the override to inherit the built-in default or set `provider: dizhi` and `model: gen-studio-Qwen3.6-27B-ygNP`.
4. Start Desktop and check credential status in Settings → Models. On installations without a deployment credential, enter the Dizhi key there.
5. Restart Desktop and check the model in a new conversation. Existing conversations retain their explicit selection; change it in that conversation's model selector when needed.

An overwrite installation preserves Profile overrides. The packaged credential is available on first launch of a fresh installation.

To inherit the official adapter defaults for Dizhi, remove the old provisional `contextWindow: 32768` and `maxTokens: 8192` fields from that model in any Profile override. Do not change the adapter constants or its remaining-context calculation. Logged adapter defaults are resolved again on the next request; explicit Agent and Session output settings remain authoritative.

For Qwen, merge both `compat.thinkingFormat: qwen-chat-template` and the model's `reasoningEfforts` below. The provider's `reasoning: 'off'` alone does not send a thinking-disable parameter without the declared capability and wire dialect. Off sends `enable_thinking: false`; an explicit High selection sends `true`. The gateway and model service must honor this chat-template parameter. Select Off in existing conversations that explicitly enabled thinking.

Merge this key-free example into the target Profile:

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

## Verification

Verify target-machine routing, then confirm the credential in Settings and `qwen4` in the model picker.

```powershell
Test-NetConnection -ComputerName 10.76.22.59 -Port 80
```

Run a synthetic-text conversation to verify authentication and streaming. Validate tool calling through a real Team review. Validate vision separately before reviewing images, scanned pages or rendered spreadsheets; Dizhi currently declares text only. Unverified document portions remain `UNVERIFIED`.

With Qwen thinking set to Off, verify that the outbound request contains `chat_template_kwargs.enable_thinking: false` and that a PPT content or SVG task produces text or tool actions. If a request still ends at its output limit with only reasoning and no text or tool actions, verify the server's handling of the toggle before repeating the task. A new conversation alone does not change the provider configuration.

For 401 or 403, check the credential and gateway permission. For 404, check the Base URL prefix and model ID. For output-limit errors, check `max_tokens`.

Local mock HTTP and isolated browser snapshots cover configuration and first use. Live inference, streaming and tool calling require access to the internal endpoint.

<a id="dev-note"></a>

## Dev Note

None.
