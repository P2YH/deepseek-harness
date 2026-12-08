---
kind: upgrade-guide
description: "The intranet model catalog removes the built-in Hezhi route and displays the Dizhi model as qwen4."
---

# Intranet model defaults

English | [中文](guide.zh.md)

## Change

The built-in intranet catalog contains Dizhi only and displays its model as `qwen4`. The provider ID `dizhi`, model ID `gen-studio-Qwen3.6-27B-ygNP`, and credential reference `DIZHI_API_KEY` continue to identify the same route. New installers provision the Dizhi key from the existing deployment file. A saved `hezhi-dsv4` selection requires an available custom provider or a new selection.

## Migration

1. If `$DSH_HOME/profiles/desktop/cordis.patch.yml` overrides `llm-pi-ai.config.providers`, update its Dizhi entry and remove any legacy preset you no longer need. For a default pinned to `hezhi-dsv4`, remove the `agent-default-model` override or set it to Dizhi. [Intranet installation and upgrades](../../../cookbook/intranet-model-packaging.md#installation-and-upgrades)
2. Open a new conversation and verify the selected model is `qwen4`. In existing conversations set to the removed route, select `qwen4` before sending another message.
