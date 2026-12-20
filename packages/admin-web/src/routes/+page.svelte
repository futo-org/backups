<script lang="ts">
  import {
    getStats,
    listBatches,
    listEmailCampaigns,
    listFeatures,
    listInviteCodes,
    listSettings,
    type DiscordInviteBatchDto,
    type EmailCampaignDto,
    type InviteCodeDto,
  } from '$lib/api/fetch-client';
  import PageHeader from '$lib/components/PageHeader.svelte';
  import { navigation } from '$lib/navigation';
  import { formatBytes, formatDateTime, formatNumber, formatRelative } from '$lib/utils/format';
  import {
    Badge,
    Card,
    CardBody,
    CardHeader,
    CardTitle,
    Heading,
    Icon,
    Link,
    LoadingSpinner,
    Text,
    type Color,
  } from '@immich/ui';
  import { onMount, type Snippet } from 'svelte';

  class Widget<T> {
    data = $state<T | null>(null);
    failed = $state(false);
    private readonly fetchData: () => Promise<T>;

    constructor(fetchData: () => Promise<T>) {
      this.fetchData = fetchData;
    }

    async load() {
      try {
        this.data = await this.fetchData();
      } catch (error) {
        console.error(error);
        this.failed = true;
      }
    }
  }

  const descriptions: Record<string, string> = {
    '/users': 'Accounts, sessions, connections, flag overrides and support logs.',
    '/repositories': 'Restic repositories across every user.',
    '/billing': 'Subscriptions, outstanding and failed payments, metering health and retention.',
    '/billing/free-storage': 'Manage Discord offers, direct grants and email domains.',
    '/allowlist': 'Who may sign up during the beta, and their invite emails.',
    '/invite-codes': 'Shareable invite codes with use limits and expiry.',
    '/discord-invites': 'Invite batches posted by the Discord bot and their claims.',
    '/features': 'Flag registry, per-user overrides and batch rollouts.',
    '/email/compose': 'Write a markdown email; send it now, schedule it or save a draft.',
    '/email/campaigns': 'Sent, scheduled and draft campaigns with per-recipient delivery.',
    '/email/suppressions': 'Addresses that unsubscribed, complained or bounced.',
    '/columbo': 'Ask the investigation agent about one user’s telemetry.',
    '/settings': 'Client config overrides per global, site and cluster scope.',
  };

  const sections = navigation
    .map((group) => ({
      ...group,
      items: group.items.filter((item) => item.href !== '/'),
    }))
    .filter((group) => group.items.length > 0);

  const campaignColors: Record<EmailCampaignDto['status'], Color> = {
    draft: 'secondary',
    scheduled: 'primary',
    sending: 'info',
    interrupted: 'warning',
    sent: 'success',
    partial: 'danger',
  };

  const isActiveCode = (code: InviteCodeDto, now: number) =>
    !code.revokedAt &&
    (!code.expiresAt || new Date(code.expiresAt).getTime() > now) &&
    (code.maxUses === null || code.uses < code.maxUses);

  const isOpenBatch = (batch: DiscordInviteBatchDto) => !batch.cancelledAt && batch.claimed < batch.maxClaims;

  const flags = new Widget(async () => {
    const { flags } = await listFeatures();
    return {
      total: flags.length,
      rollingOut: flags.filter((flag) => flag.stage === 'experimental' || flag.stage === 'beta').length,
      overrides: flags.reduce((sum, flag) => sum + flag.overrides, 0),
    };
  });

  const stats = new Widget(() => getStats());

  const settings = new Widget(async () => (await listSettings()).settings.length);

  const inviteCodes = new Widget(async () => {
    const { items } = await listInviteCodes();
    const now = Date.now();
    return {
      total: items.length,
      active: items.filter((code) => isActiveCode(code, now)).length,
    };
  });

  const batches = new Widget(async () =>
    (await listBatches()).items.toSorted((a, b) => b.createdAt.localeCompare(a.createdAt)),
  );

  const campaigns = new Widget(async () => (await listEmailCampaigns({ limit: '5' })).items);

  onMount(() => {
    for (const widget of [stats, flags, settings, inviteCodes, batches, campaigns]) {
      void widget.load();
    }
  });
</script>

{#snippet widgetState(widget: { data: unknown; failed: boolean })}
  {#if widget.failed}
    <Text color="muted" size="small">Unavailable</Text>
  {:else}
    <LoadingSpinner size="small" />
  {/if}
{/snippet}

{#snippet stat(href: string, label: string, widget: { data: unknown; failed: boolean }, body: Snippet)}
  <a {href} class="block rounded-2xl focus-visible:outline-2 focus-visible:outline-primary">
    <Card class="h-full transition-colors hover:border-primary">
      <CardBody>
        <Text color="muted" size="small">{label}</Text>
        <div class="mt-1 min-h-14">
          {#if widget.data === null}
            {@render widgetState(widget)}
          {:else}
            {@render body()}
          {/if}
        </div>
      </CardBody>
    </Card>
  </a>
{/snippet}

<PageHeader title="Overview" description="FUTO Backups administration at a glance." />

<div class="mb-4 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
  {#snippet usersBody()}
    <Heading size="large" tag="p">{formatNumber(stats.data?.users.total ?? 0)}</Heading>
    <Text size="small" color="muted"
      >+{formatNumber(stats.data?.users.createdLastWeek ?? 0)} this week, +{formatNumber(
        stats.data?.users.createdLastMonth ?? 0,
      )} this month, {formatNumber(stats.data?.users.disabled ?? 0)} disabled</Text
    >
  {/snippet}
  {@render stat('/users', 'Users', stats, usersBody)}

  {#snippet repositoriesBody()}
    <Heading size="large" tag="p">{formatNumber(stats.data?.repositories.total ?? 0)}</Heading>
    <Text size="small" color="muted">{formatBytes(stats.data?.repositories.sizeBytes ?? 0)} stored</Text>
  {/snippet}
  {@render stat('/repositories', 'Repositories', stats, repositoriesBody)}

  <Card class="sm:col-span-2">
    <CardBody>
      <Text color="muted" size="small">Repositories by connection type</Text>
      <div class="mt-2 min-h-14">
        {#if stats.data === null}
          {@render widgetState(stats)}
        {:else if stats.data.repositories.byConnectionType.length === 0}
          <Text color="muted" size="small">No repositories yet.</Text>
        {:else}
          <ul class="grid grid-cols-2 gap-x-6 gap-y-1 sm:grid-cols-3">
            {#each stats.data.repositories.byConnectionType as type (type.connectionType)}
              <li class="flex items-baseline justify-between gap-2">
                <Link href="/repositories?connectionType={encodeURIComponent(type.connectionType)}"
                  >{type.connectionType}</Link
                >
                <span class="text-sm"
                  ><span class="font-semibold">{formatNumber(type.count)}</span>
                  <span class="text-gray-500 dark:text-gray-400">· {formatBytes(type.sizeBytes)}</span></span
                >
              </li>
            {/each}
          </ul>
        {/if}
      </div>
    </CardBody>
  </Card>
</div>

<div class="mb-8 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
  {#snippet flagsBody()}
    <Heading size="large" tag="p">{formatNumber(flags.data?.total ?? 0)}</Heading>
    <Text size="small" color="muted"
      >{flags.data?.rollingOut ?? 0} in rollout, {formatNumber(flags.data?.overrides ?? 0)} overrides</Text
    >
  {/snippet}
  {@render stat('/features', 'Feature flags', flags, flagsBody)}

  {#snippet inviteCodesBody()}
    <Heading size="large" tag="p">{formatNumber(inviteCodes.data?.active ?? 0)}</Heading>
    <Text size="small" color="muted">active of {formatNumber(inviteCodes.data?.total ?? 0)}</Text>
  {/snippet}
  {@render stat('/invite-codes', 'Invite codes', inviteCodes, inviteCodesBody)}

  {#snippet batchesBody()}
    <Heading size="large" tag="p">{formatNumber(batches.data?.filter(isOpenBatch).length ?? 0)}</Heading>
    <Text size="small" color="muted">open of {formatNumber(batches.data?.length ?? 0)} batches</Text>
  {/snippet}
  {@render stat('/discord-invites', 'Discord invite batches', batches, batchesBody)}

  {#snippet settingsBody()}
    <Heading size="large" tag="p">{formatNumber(settings.data ?? 0)}</Heading>
    <Text size="small" color="muted">scopes overridden</Text>
  {/snippet}
  {@render stat('/settings', 'Settings', settings, settingsBody)}
</div>

<div class="mb-8 grid grid-cols-1 gap-4 lg:grid-cols-2">
  <Card>
    <CardHeader>
      <div class="flex items-center justify-between gap-2">
        <CardTitle tag="h2" size="small">Recent email campaigns</CardTitle>
        <Link href="/email/campaigns" class="text-sm">All campaigns</Link>
      </div>
    </CardHeader>
    <CardBody>
      {#if campaigns.data === null}
        {@render widgetState(campaigns)}
      {:else if campaigns.data.length === 0}
        <Text color="muted" size="small">No campaigns sent yet.</Text>
      {:else}
        <ul class="flex flex-col gap-3">
          {#each campaigns.data as campaign (campaign.id)}
            <li class="flex items-center justify-between gap-3">
              <div class="flex min-w-0 flex-col">
                <Link href="/email/campaigns/{campaign.id}" class="truncate">{campaign.subject}</Link>
                <Text size="tiny" color="muted"
                  ><span title={formatDateTime(campaign.createdAt)}>{formatRelative(campaign.createdAt)}</span>
                  · {formatNumber(campaign.sentCount)}/{formatNumber(campaign.recipientCount)} sent</Text
                >
              </div>
              <Badge size="small" color={campaignColors[campaign.status]}>{campaign.status}</Badge>
            </li>
          {/each}
        </ul>
      {/if}
    </CardBody>
  </Card>

  <Card>
    <CardHeader>
      <div class="flex items-center justify-between gap-2">
        <CardTitle tag="h2" size="small">Recent Discord invite batches</CardTitle>
        <Link href="/discord-invites" class="text-sm">All batches</Link>
      </div>
    </CardHeader>
    <CardBody>
      {#if batches.data === null}
        {@render widgetState(batches)}
      {:else if batches.data.length === 0}
        <Text color="muted" size="small">No batches posted yet.</Text>
      {:else}
        <ul class="flex flex-col gap-3">
          {#each batches.data.slice(0, 5) as batch (batch.id)}
            <li class="flex items-center justify-between gap-3">
              <div class="flex min-w-0 flex-col">
                <span
                  >{formatNumber(batch.claimed)}/{formatNumber(batch.maxClaims)} claimed,
                  {formatNumber(batch.used)} used</span
                >
                <Text size="tiny" color="muted"
                  ><span title={formatDateTime(batch.createdAt)}>{formatRelative(batch.createdAt)}</span></Text
                >
              </div>
              {#if batch.cancelledAt}
                <Badge size="small" color="secondary">Cancelled</Badge>
              {:else if isOpenBatch(batch)}
                <Badge size="small" color="success">Open</Badge>
              {:else}
                <Badge size="small" color="info">Full</Badge>
              {/if}
            </li>
          {/each}
        </ul>
      {/if}
    </CardBody>
  </Card>
</div>

{#each sections as group (group.title)}
  <section class="mb-8">
    <Heading size="small" tag="h2" class="mb-3">{group.title}</Heading>
    <div class="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
      {#each group.items as item (item.href)}
        <a href={item.href} class="block rounded-2xl focus-visible:outline-2 focus-visible:outline-primary">
          <Card class="h-full transition-colors hover:border-primary">
            <CardBody>
              <div class="flex items-start gap-3">
                <Icon icon={item.icon} size="1.5rem" class="mt-0.5 shrink-0 text-primary" />
                <div class="flex min-w-0 flex-col gap-1">
                  <Text fontWeight="semi-bold">{item.title}</Text>
                  {#if descriptions[item.href]}
                    <Text size="small" color="muted">{descriptions[item.href]}</Text>
                  {/if}
                </div>
              </div>
            </CardBody>
          </Card>
        </a>
      {/each}
    </div>
  </section>
{/each}
