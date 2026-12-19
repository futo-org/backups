---
title: Restic endpoints
description: Back up other machines with restic through the standalone container, without sharing your FUTO account
order: 6
---

The standalone container can act as a restic server for the other machines on your network. Each **restic endpoint** is a FUTO Backups repository with its own name and secret. A laptop running [restic](https://restic.net/) backs up to the endpoint, and the container forwards everything to FUTO storage. The laptop never sees your FUTO account.

Restic endpoints are only available in the [standalone container](/getting-started/standalone), and only once it is connected to a FUTO Backups account.

## Publish the endpoint port

Endpoints are served on port 22677, separately from the app on 22676. Publish it alongside the app's port:

```bash
docker run -d --name futo-backups \
  --restart always \
  --stop-timeout 60 \
  -p 127.0.0.1:22676:22676 \
  -p 22677:22677 \
  -v "$HOME/.yucca:/data" \
  -v futo-backups-cache:/cache \
  --tmpfs /tmp:size=1g \
  ghcr.io/futo-org/backups/standalone:v1
```

Or with Compose:

```yaml
# compose.yml
name: futo-backups

services:
  backups:
    image: ghcr.io/futo-org/backups/standalone:v1
    ports:
      - 127.0.0.1:22676:22676
      - 22677:22677
    volumes:
      - data:/data
      - cache:/cache
    tmpfs:
      - /tmp:size=1g
    restart: always
    stop_grace_period: 1m

volumes:
  data:
    name: futo-backups-data
  cache:
    name: futo-backups-cache
```

If you already run the container with Compose, add only the `22677:22677` line to your existing `ports:`.

Port 22677 accepts only endpoint credentials, so it is safe to publish beyond localhost in a way the app's own port is not. It still speaks plain HTTP; see [security](#security).

## Create an endpoint

1. Go to **Restic Endpoints** and select **Create new restic endpoint**.
2. Give it a **Name**, such as `laptop`. Use lowercase letters, digits, dashes and underscores. The name is the username in the restic URL and the repository name in your FUTO account.
3. Turn on **Append-only** if clients should only ever add snapshots. See [append-only endpoints](#appendonly-endpoints).
4. Select **Save**. The repository is created in your FUTO account straight away.
5. Copy the repository URL. **Its secret is shown only once.**

## Serve an existing repository

An endpoint can also serve a repository that is already in your FUTO account instead of creating one, for example to restore on a new machine after the old one died, or to reach the repository of an endpoint you deleted.

1. Go to **Restic Endpoints** and select **Create new restic endpoint**.
2. Under **Repository**, pick the repository. The list leaves out the repositories this container's own backups use and the ones another endpoint already serves.
3. Check the **Name**: it is filled in from the repository's name and becomes the username in the restic URL. The repository keeps its own name in your FUTO account.
4. Select **Save** and copy the repository URL.

Skip `restic init`, since the repository already exists, and use the same **repository password** that was used to create it.

The endpoint takes its append-only setting from the repository: an append-only repository can only ever be served append-only, and a normal one cannot be made append-only from here.

> [!WARNING]
> A repository that is not append-only can be pruned through the endpoint. If it belongs to another connection, such as Immich or another machine, `restic forget` and `restic prune` from the endpoint delete snapshots that connection made and can conflict with its own retention. Use the endpoint to restore, not to manage that repository.

## Connect restic

On the machine you want to back up:

```bash
export RESTIC_REPOSITORY='rest:http://laptop:<secret>@<server>:22677/'
restic init
restic backup ~/Documents
```

Run `restic init` once, the first time. After that, use any restic command as usual: `backup`, `snapshots`, `restore`, `check`.

restic still asks for its own **repository password**. That password encrypts your data on the client before it leaves the machine. It is not the endpoint secret, it never reaches the container or FUTO Backups, and nobody can recover it for you. Keep it somewhere safe.

## Using your own address

By default the app builds endpoint URLs from the address you opened it on, plus port 22677. When clients reach the endpoints somewhere else, for example through a reverse proxy, a different published port or a hostname, set `YUCCA_RESTIC_ENDPOINTS_PUBLIC_URL` to the base URL they use:

```yaml
services:
  backups:
    environment:
      YUCCA_RESTIC_ENDPOINTS_PUBLIC_URL: https://restic.example.com/
```

Every URL the app shows then starts from that base, for example `rest:https://laptop:<secret>@restic.example.com/`. A path works too, such as `https://example.com/restic/`, if your reverse proxy serves the endpoints under one.

## Creating endpoints from a script

To create endpoints without the web app, for example while provisioning machines, use an [API key](/guides/api-keys).

## Append-only endpoints

An append-only endpoint lets clients add snapshots but never delete or prune them. If the machine using it is compromised, for example by ransomware, the attacker cannot wipe its backups.

Append-only cannot be turned off from the app. To lift it later, contact [support](/help/support).

Because clients cannot run `restic forget` or `restic prune` against an append-only endpoint, its repository only ever grows.

## Rotating and deleting

Each endpoint's menu has two actions:

- **Rotate secret** issues a new secret and stops the old one working immediately. Use it if a secret leaks, then give your clients the new URL.
- **Delete** stops the endpoint's credential working immediately. Its repository and every snapshot in it stay in your FUTO account, and a new endpoint can [serve it again](#serve-an-existing-repository).

## Security

The endpoint listener speaks plain HTTP, so the secret and your already-encrypted data cross the network unprotected by TLS. Keep port 22677 on a network you trust, or put it behind a reverse proxy that adds TLS and set `YUCCA_RESTIC_ENDPOINTS_PUBLIC_URL` to its `https://` address.

## Settings

| Variable | Default in the image | Purpose |
| --- | --- | --- |
| `YUCCA_RESTIC_ENDPOINTS_LISTEN` | `0.0.0.0:22677` | Address the endpoint listener binds inside the container. Set it to an empty value to turn restic endpoints off |
| `YUCCA_RESTIC_ENDPOINTS_PUBLIC_URL` | not set | Base URL clients use to reach the endpoints, shown in every endpoint URL in the app |
