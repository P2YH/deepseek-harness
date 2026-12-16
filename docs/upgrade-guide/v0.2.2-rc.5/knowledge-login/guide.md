---
kind: upgrade-guide
description: Intranet desktop knowledge login uses standalone knowledge accounts instead of Keycloak accounts.
---

# Intranet knowledge login

English | [中文](guide.zh.md)

## Change

Intranet builds with `DSH_DESKTOP_OUTLINE_LOGIN=1` now select the standalone knowledge service at `http://127.0.0.1:17380`. The desktop does not import Keycloak accounts or Outline documents.

## Migration

1. Provision a user in the standalone knowledge service and check that `GET /readyz` returns `200`.
2. Replace the old build flag with `DSH_DESKTOP_KNOWLEDGE_WORKBENCH_ORIGIN=http://127.0.0.1:17380` or an HTTPS origin for a remote service. Rebuild the intranet desktop.
3. Sign in with the new account and check that the knowledge base lists the expected spaces.
