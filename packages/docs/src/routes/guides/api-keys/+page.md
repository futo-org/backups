---
title: API keys
description: Let scripts and other tools drive the standalone container, for example to create restic endpoints
order: 7
---

The [standalone container](/getting-started/standalone) is run by its own API, the same one its web app uses. An **API key** lets a script call that API without signing in, for example to create a [restic endpoint](/guides/restic-endpoints) for every new machine you provision.

API keys only matter once the container is connected to a FUTO Backups account. Before that the API needs no authentication at all. With `YUCCA_DISABLE_AUTH=true` it never does, so API keys are turned off entirely.

## Create a key

1. Connect the app to your FUTO account, then open **Configure** and expand **API keys**.
2. Select **Create new API key** and give it a **Name** that says what will use it.
3. Copy the key. **It is shown only once.**

Keys start with `fbk_`. The list shows each key's first characters and when it was last used, so you can tell keys apart and spot ones nothing uses any more.

## Use a key

Send the key as a bearer token on port 22676:

```bash
curl -X POST http://localhost:22676/api/futo-backups/restic-endpoint \
  -H 'Authorization: Bearer fbk_...' \
  -H 'Content-Type: application/json' \
  -d '{"name": "laptop", "appendOnly": true}'
```

The response holds the new endpoint and its secret, which, like in the app, is returned only once. Build the restic URL from them as `rest:http://<name>:<secret>@<server>:22677/`.

Other useful calls:

| Call | What it does |
| --- | --- |
| `GET /api/futo-backups/restic-endpoint` | List restic endpoints |
| `GET /api/futo-backups/restic-endpoint/repositories` | List existing repositories an endpoint can serve; pass one's `id` as `repositoryId` when creating an endpoint to serve it instead of creating a new repository |
| `POST /api/futo-backups/restic-endpoint/<id>/secret` | Rotate an endpoint's secret |
| `DELETE /api/futo-backups/restic-endpoint/<id>` | Delete an endpoint; its repository stays in your account |

## What a key can do

A key can do anything you can do in the app: manage backups, schedules, restic endpoints and settings. There are two exceptions: managing API keys, and connecting the app to a FUTO account. Both need you to be signed in, so a leaked key cannot create replacements for itself or take over the instance.

A key belongs to the FUTO account the app was connected to when you created it. If you connect the app to a different account, existing keys stop working; create new ones.

Treat a key like a password. If one leaks, open **Configure**, expand **API keys** and select **Revoke** on it; it stops working immediately.

> [!WARNING]
> Port 22676 speaks plain HTTP. A key sent over the network is readable by anyone who can see the traffic, so call the API from the same machine, or put it behind a reverse proxy with TLS, as [ports and access](/getting-started/standalone#ports-and-access) recommends for the app itself.
