---
kind: upgrade-guide
description: 内网桌面版知识库登录改用自研知识服务账号，不再使用 Keycloak 账号。
---

# 内网知识库登录

[English](guide.md) | 中文

## 变更

使用 `DSH_DESKTOP_OUTLINE_LOGIN=1` 构建的内网桌面版现在连接 `http://127.0.0.1:17380` 上的自研知识服务。桌面端不会导入 Keycloak 账号或 Outline 文档。

## 迁移

1. 在自研知识服务中开通账号，确认 `GET /readyz` 返回 `200`。
2. 将旧构建开关替换为 `DSH_DESKTOP_KNOWLEDGE_WORKBENCH_ORIGIN=http://127.0.0.1:17380`，远程部署则填写 HTTPS 服务源地址。重新构建内网桌面版。
3. 使用新账号登录，确认知识库中显示预期的空间。
