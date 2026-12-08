---
kind: upgrade-guide
description: "内网模型目录移除核智内置路由，地研院的模型显示为 qwen4。"
---

# 内网模型默认配置

[English](guide.md) | 中文

## 变更

内网模型目录仅内置地研院，模型显示为 `qwen4`。Provider ID `dizhi`、模型 ID `gen-studio-Qwen3.6-27B-ygNP` 和凭据引用 `DIZHI_API_KEY` 继续指向原服务。新版安装包从现有部署文件预置地研院密钥。已保存的 `hezhi-dsv4` 选择需要可用的自定义 provider，或改选现有模型。

## 迁移

1. 如果 `$DSH_HOME/profiles/desktop/cordis.patch.yml` 覆盖了 `llm-pi-ai.config.providers`，更新其中的地研院条目，并移除已停用的预置项。如果默认模型固定为 `hezhi-dsv4`，删除 `agent-default-model` 覆盖或改设为地研院。[内网安装与升级](../../../cookbook/intranet-model-packaging.zh.md#installation-and-upgrades)
2. 新建会话，确认选中 `qwen4`。已选用移除路由的旧会话在继续发送消息前请选择 `qwen4`。
