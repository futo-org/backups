<script lang="ts">
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { getInvestigation, startInvestigation, type ColumboInvestigationDto } from '$lib/api/fetch-client';
  import PageHeader from '$lib/components/PageHeader.svelte';
  import { formatNumber } from '$lib/utils/format';
  import { errorMessage } from '$lib/utils/handle-error';
  import {
    Alert,
    Badge,
    Button,
    Card,
    CardBody,
    CardHeader,
    CardTitle,
    Field,
    HelperText,
    Input,
    LoadingSpinner,
    Text,
    Textarea,
    type Color,
  } from '@immich/ui';
  import { mdiMagnify, mdiPlus } from '@mdi/js';
  import { resolveUserId } from './user';

  const POLL_INTERVAL_MS = 3000;
  const MAX_PROMPT_LENGTH = 2000;

  const statusColors: Record<ColumboInvestigationDto['status'], Color> = {
    running: 'info',
    done: 'success',
    failed: 'danger',
  };

  const jobId = $derived(page.url.searchParams.get('id'));

  let user = $state(page.url.searchParams.get('userId') ?? '');
  let prompt = $state('');
  let starting = $state(false);
  let formError = $state<string | null>(null);
  let notConfigured = $state(false);

  let investigation = $state<ColumboInvestigationDto | null>(null);
  let pollError = $state<string | null>(null);

  const statusOf = (error: unknown) => (error as { status?: number } | undefined)?.status;

  const fail = (error: unknown, fallback: string) => {
    if (statusOf(error) === 501) {
      notConfigured = true;
    }
    return error instanceof Error && !('status' in error) ? error.message : errorMessage(error, fallback);
  };

  $effect(() => {
    investigation = null;
    pollError = null;
    if (!jobId) {
      return;
    }

    const id = jobId;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let cancelled = false;

    const poll = async () => {
      try {
        const result = await getInvestigation(id);
        if (cancelled) {
          return;
        }
        investigation = result;
        pollError = null;
      } catch (error) {
        if (cancelled) {
          return;
        }
        const status = statusOf(error);
        pollError = fail(error, 'Failed to load the investigation');
        if (status === 404) {
          pollError += '. Columbo keeps investigations in memory, so they are lost when it restarts.';
        }
        if (status === 404 || status === 501) {
          return;
        }
      }
      if (!cancelled && investigation?.status !== 'done' && investigation?.status !== 'failed') {
        timer = setTimeout(() => void poll(), POLL_INTERVAL_MS);
      }
    };

    void poll();

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  });

  const start = async (event: SubmitEvent) => {
    event.preventDefault();
    starting = true;
    formError = null;
    try {
      const userId = await resolveUserId(user.trim());
      const { id } = await startInvestigation({
        userId,
        prompt: prompt.trim(),
      });
      await goto(`/columbo?id=${encodeURIComponent(id)}`, {
        keepFocus: true,
        noScroll: true,
      });
    } catch (error) {
      formError = fail(error, 'Failed to start the investigation');
    } finally {
      starting = false;
    }
  };
</script>

<PageHeader title="Columbo" description="Ask the investigation agent about one user's telemetry and repositories.">
  {#snippet actions()}
    {#if jobId}
      <Button leadingIcon={mdiPlus} variant="outline" href="/columbo">New investigation</Button>
    {/if}
  {/snippet}
</PageHeader>

{#if notConfigured}
  <Alert color="warning" title="Columbo is not configured" class="mb-6">
    yucca-admin-api has no COLUMBO_URL, so investigations cannot be started or viewed here.
  </Alert>
{/if}

{#if jobId}
  <Card>
    <CardHeader>
      <div class="flex flex-wrap items-center justify-between gap-2">
        <CardTitle tag="h2">Investigation <span class="font-mono text-sm">{jobId}</span></CardTitle>
        {#if investigation}
          <Badge color={statusColors[investigation.status]}>{investigation.status}</Badge>
        {/if}
      </div>
    </CardHeader>
    <CardBody>
      <div class="flex flex-col gap-4">
        {#if pollError}
          <Alert color="danger">{pollError}</Alert>
        {/if}

        {#if !investigation && !pollError}
          <div class="flex justify-center p-8"><LoadingSpinner /></div>
        {:else if investigation}
          {#if investigation.status === 'running'}
            <div class="flex items-center gap-2">
              <LoadingSpinner size="small" />
              <Text color="muted">Investigating… this page refreshes every few seconds.</Text>
            </div>
          {/if}

          {#if investigation.note}
            <pre
              class="rounded-lg bg-subtle p-4 font-sans text-sm leading-relaxed whitespace-pre-wrap">{investigation.note}</pre>
          {/if}

          {#if investigation.error}
            <Alert color="danger" title="Investigation failed">
              <span class="whitespace-pre-wrap">{investigation.error}</span>
            </Alert>
          {/if}

          <div class="flex flex-wrap gap-x-6 gap-y-1 text-sm">
            <span>{formatNumber(investigation.toolCalls)} tool calls</span>
            <span>{formatNumber(investigation.promptTokens)} prompt tokens</span>
            <span>{formatNumber(investigation.completionTokens)} completion tokens</span>
          </div>

          {#if investigation.queries.length > 0}
            <details>
              <summary class="cursor-pointer text-sm">{investigation.queries.length} queries</summary>
              <ol class="mt-2 flex flex-col gap-2">
                {#each investigation.queries as query, index (index)}
                  <li>
                    <pre
                      class="overflow-x-auto rounded-lg bg-subtle p-2 font-mono text-xs whitespace-pre-wrap">{query}</pre>
                  </li>
                {/each}
              </ol>
            </details>
          {/if}
        {/if}
      </div>
    </CardBody>
  </Card>
{:else}
  <form class="flex max-w-2xl flex-col gap-4" onsubmit={start}>
    <Field label="User" description="Email address or user id." required>
      <Input bind:value={user} placeholder="user@example.com" />
    </Field>
    <Field label="Question" required>
      <Textarea
        bind:value={prompt}
        rows={6}
        maxlength={MAX_PROMPT_LENGTH}
        placeholder="Why have their nightly backups been failing since Tuesday?"
      />
      <HelperText color="muted">{prompt.length} / {MAX_PROMPT_LENGTH}</HelperText>
    </Field>
    {#if formError}
      <Alert color="danger">{formError}</Alert>
    {/if}
    <div>
      <Button
        type="submit"
        leadingIcon={mdiMagnify}
        loading={starting}
        disabled={starting || notConfigured || !user.trim() || !prompt.trim()}>Investigate</Button
      >
    </div>
  </form>
{/if}
