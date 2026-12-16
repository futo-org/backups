<script lang="ts">
  import {
    getUser,
    listFeatures,
    listUsers,
    resolveEmailAudience,
    type EmailAudienceResponseDto,
    type EmailCategory,
    type FeatureFlagDefDto,
    type UserDto,
  } from '$lib/api/fetch-client';
  import { isAudienceEmpty, isValidEmail, parseEmails, type Audience, type ConnectionType } from '$lib/email/audience';
  import { formatNumber } from '$lib/utils/format';
  import { errorMessage, handleError } from '$lib/utils/handle-error';
  import { ConnectionTypes } from '@common/server/connections';
  import {
    Alert,
    Badge,
    Button,
    Field,
    IconButton,
    Input,
    LoadingSpinner,
    MultiSelect,
    Switch,
    Text,
    Textarea,
  } from '@immich/ui';
  import { mdiAccountSearchOutline, mdiClose } from '@mdi/js';
  import { onMount, untrack } from 'svelte';

  type Props = {
    audience: Audience;
    category: EmailCategory | null;
    count?: number | null;
    withoutInvite?: number;
    resolving?: boolean;
  };

  let {
    audience = $bindable(),
    category,
    count = $bindable(null),
    withoutInvite = $bindable(0),
    resolving = $bindable(false),
  }: Props = $props();

  let flags = $state<FeatureFlagDefDto[]>([]);
  let picked = $state<Record<string, Pick<UserDto, 'email' | 'name'>>>({});
  let search = $state('');
  let results = $state<UserDto[]>([]);
  let searching = $state(false);
  let rawEmails = $state(untrack(() => audience.emails.join('\n')));
  let resolved = $state<EmailAudienceResponseDto | null>(null);
  let resolveError = $state<string | null>(null);
  let showSample = $state(false);

  const parsedEmails = $derived(parseEmails(rawEmails));
  const invalidEmails = $derived(parsedEmails.filter((email) => !isValidEmail(email)));

  $effect(() => {
    const emails = parsedEmails.filter((email) => isValidEmail(email));
    untrack(() => {
      if (emails.join() !== audience.emails.join()) {
        audience.emails = emails;
      }
    });
  });

  onMount(async () => {
    try {
      flags = (await listFeatures()).flags;
    } catch (error) {
      handleError(error, 'Failed to load feature flags');
    }
    const labels = await Promise.all(
      audience.userIds.map(async (id) => {
        try {
          const { user } = await getUser(id);
          return [id, { email: user.email, name: user.name }] as const;
        } catch {
          return [id, { email: id, name: 'Unknown user' }] as const;
        }
      }),
    );
    picked = Object.fromEntries(labels);
  });

  $effect(() => {
    const q = search.trim();
    results = [];
    searching = false;
    if (!q) {
      return;
    }
    let cancelled = false;
    const timer = setTimeout(async () => {
      searching = true;
      try {
        const page = await listUsers({ q, limit: '8' });
        if (!cancelled) {
          results = page.items;
        }
      } catch (error) {
        if (!cancelled) {
          handleError(error, 'User search failed');
        }
      } finally {
        if (!cancelled) {
          searching = false;
        }
      }
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  });

  $effect(() => {
    const snapshot = $state.snapshot(audience);
    const resolveFor = category ?? 'transactional';
    if (isAudienceEmpty(snapshot)) {
      resolved = null;
      count = 0;
      withoutInvite = 0;
      resolving = false;
      return;
    }
    let cancelled = false;
    resolving = true;
    const timer = setTimeout(async () => {
      try {
        const result = await resolveEmailAudience({ audience: snapshot, category: resolveFor });
        if (!cancelled) {
          resolved = result;
          count = result.count;
          withoutInvite = result.withoutInviteCount;
          resolveError = null;
        }
      } catch (error) {
        if (!cancelled) {
          resolveError = errorMessage(error, 'Failed to resolve the audience');
          count = null;
        }
      } finally {
        if (!cancelled) {
          resolving = false;
        }
      }
    }, 400);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  });

  const pick = (user: UserDto) => {
    picked[user.id] = { email: user.email, name: user.name };
    if (!audience.userIds.includes(user.id)) {
      audience.userIds = [...audience.userIds, user.id];
    }
    search = '';
  };

  const unpick = (id: string) => {
    audience.userIds = audience.userIds.filter((userId) => userId !== id);
    delete picked[id];
  };

  const flagOptions = $derived(
    flags.map((flag) => ({ value: flag.key, label: `${flag.key}${flag.default ? ' (default on)' : ''}` })),
  );
</script>

<div class="flex flex-col gap-5">
  <div class="grid gap-4 sm:grid-cols-2">
    <Field label="All users" description="Every account.">
      <Switch bind:checked={audience.allUsers} />
    </Field>
    <Field label="Pending allowlist" description="Allowlisted emails that never signed up.">
      <Switch bind:checked={audience.allowlistPending} />
    </Field>
    <Field
      label="Include disabled accounts"
      description="Applies to every user segment; picked users always receive it."
    >
      <Switch bind:checked={audience.includeDisabled} />
    </Field>
  </div>

  <div class="grid gap-4 sm:grid-cols-2">
    <Field label="Users with feature flag on" description="Resolved value: override, else registry default.">
      <MultiSelect options={flagOptions} bind:values={audience.featureFlags} placeholder="Any flag" />
    </Field>
    <Field label="Users with a connection of type">
      <MultiSelect
        options={ConnectionTypes.map((type) => ({ value: type, label: type }))}
        values={audience.connectionTypes}
        onChange={(values: string[]) => (audience.connectionTypes = values as ConnectionType[])}
        placeholder="Any type"
      />
    </Field>
  </div>

  <Field label="Specific users" description="Search by email, name or exact sub.">
    <div class="relative">
      <Input bind:value={search} leadingIcon={mdiAccountSearchOutline} placeholder="Search users…" />
      {#if search.trim()}
        <div
          class="absolute z-10 mt-1 max-h-72 w-full overflow-auto rounded-xl border border-gray-300 bg-light shadow-lg dark:border-gray-700"
        >
          {#if searching && results.length === 0}
            <div class="flex justify-center p-3"><LoadingSpinner size="small" /></div>
          {:else if results.length === 0}
            <Text size="small" color="muted" class="p-3">No users match.</Text>
          {:else}
            {#each results as user (user.id)}
              <button
                type="button"
                class="flex w-full items-center justify-between gap-2 px-3 py-2 text-left hover:bg-subtle"
                onclick={() => pick(user)}
              >
                <span class="min-w-0">
                  <span class="block truncate text-sm">{user.email}</span>
                  <span class="block truncate text-xs text-muted">{user.name}</span>
                </span>
                {#if user.disabled}<Badge size="tiny" color="warning">disabled</Badge>{/if}
                {#if audience.userIds.includes(user.id)}<Badge size="tiny" color="success">added</Badge>{/if}
              </button>
            {/each}
          {/if}
        </div>
      {/if}
    </div>
  </Field>
  {#if audience.userIds.length > 0}
    <div class="-mt-3 flex flex-wrap gap-2">
      {#each audience.userIds as id (id)}
        <span class="inline-flex items-center gap-1 rounded-full bg-subtle py-0.5 pr-1 pl-3 text-sm">
          {picked[id]?.email ?? id}
          <IconButton
            icon={mdiClose}
            aria-label="Remove {picked[id]?.email ?? id}"
            size="tiny"
            variant="ghost"
            color="secondary"
            shape="round"
            onclick={() => unpick(id)}
          />
        </span>
      {/each}
    </div>
  {/if}

  <Field label="Other addresses" description="Any email, with or without an account. One per line or comma-separated.">
    <Textarea bind:value={rawEmails} rows={3} placeholder="someone@example.com" />
  </Field>
  {#if invalidEmails.length > 0}
    <Alert color="warning" size="small" class="-mt-3">Ignoring invalid: {invalidEmails.join(', ')}</Alert>
  {/if}

  <div class="flex flex-col gap-2 rounded-xl bg-subtle p-4">
    <div class="flex items-center justify-between gap-2">
      <div class="flex items-center gap-2">
        <Text fontWeight="semi-bold">Recipients</Text>
        {#if resolving}
          <LoadingSpinner size="small" />
        {:else if count !== null}
          <Badge color={count > 0 ? 'primary' : 'secondary'}>{formatNumber(count)}</Badge>
          {#if resolved && resolved.suppressedCount > 0}
            <Text size="small" color="muted">
              {formatNumber(resolved.suppressedCount)} left out (unsubscribed, complained or bounced)
            </Text>
          {/if}
        {/if}
      </div>
      {#if resolved && resolved.count > 0}
        <Button size="small" variant="ghost" color="secondary" onclick={() => (showSample = !showSample)}>
          {showSample ? 'Hide' : 'Show'} list
        </Button>
      {/if}
    </div>
    {#if resolveError}
      <Alert color="danger" size="small">{resolveError}</Alert>
    {:else if isAudienceEmpty(audience)}
      <Text size="small" color="muted">Pick at least one segment, user or address.</Text>
    {/if}
    {#if showSample && resolved}
      <ul class="max-h-64 overflow-auto text-sm">
        {#each resolved.sample as recipient (recipient.email)}
          <li class="flex justify-between gap-2 border-b border-gray-200 py-1 last:border-0 dark:border-gray-800">
            <span class="truncate">{recipient.email}</span>
            <span class="truncate text-muted">
              {recipient.inviteCode
                ? `invite ${recipient.inviteCode}`
                : recipient.userId
                  ? recipient.name || '—'
                  : 'no account'}
            </span>
          </li>
        {/each}
      </ul>
      {#if resolved.count > resolved.sample.length}
        <Text size="small" color="muted">…and {formatNumber(resolved.count - resolved.sample.length)} more</Text>
      {/if}
    {/if}
  </div>
</div>
