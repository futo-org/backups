<script lang="ts">
  import OnEvents from "$lib/components/util/OnEvents.svelte";
  import RelativeTime from "$lib/components/util/RelativeTime.svelte";
  import {
    handleShareSpeedTest,
    useCancelSpeedTest,
    useSpeedTest,
    useSpeedTestEventHandler,
    useSpeedTestResults,
    useStartSpeedTest,
  } from "$lib/services/speedTest.service";
  import { getReadableErrorMessage } from "$lib/utils/handle-error";
  import {
    announceSpeedTest,
    describeQueuePosition,
    describeQueueWait,
    describeSpeedTestBlocker,
    describeSpeedTestProblem,
    describeSpeedTestStep,
    formatLatency,
    formatLoadedLatency,
    formatMeasuredSpeed,
    getLatestResult,
    isSpeedTestShareable,
    isSpeedTestUnfinished,
  } from "$lib/utils/speedTest";
  import {
    Alert,
    Button,
    Heading,
    ProgressBar,
    Stack,
    Text,
  } from "@immich/ui";
  import { mdiShareVariantOutline } from "@mdi/js";
  import { plural, t } from "svelte-i18n-lingui";
  import SpeedTestSpeeds from "./SpeedTestSpeeds.svelte";

  const id = $props.id();

  const status = useSpeedTest();
  const isAvailable = $derived(status.data?.available ?? false);
  const results = useSpeedTestResults(() => isAvailable);
  const startTest = useStartSpeedTest();
  const cancelTest = useCancelSpeedTest();
  const events = useSpeedTestEventHandler();

  const test = $derived(status.data?.test);
  const running = $derived(isSpeedTestUnfinished(test) ? test : undefined);
  const connections = $derived(status.data?.connections ?? 0);
  const blockedBy = $derived(running ? null : (status.data?.blockedBy ?? null));
  const problem = $derived(
    test && !running ? describeSpeedTestProblem(test) : undefined,
  );
  const result = $derived(getLatestResult(test, results.data));
  const latencies = $derived(
    result
      ? [formatLatency(result), formatLoadedLatency(result)].filter(Boolean)
      : [],
  );
  const isCurrentMeasured = $derived(
    [result?.upload, result?.download].some((measured) =>
      measured?.stages.some((stage) => stage.connections === connections),
    ),
  );
  const progress = $derived(
    running?.live ? running.live.elapsedMs / running.live.totalMs : 0,
  );

  let watchedId = $state<string>();
  $effect(() => {
    if (running) {
      watchedId = running.id;
    }
  });
  const announcement = $derived(
    test && test.id === watchedId ? announceSpeedTest(test) : "",
  );

  const startAndWatch = () =>
    startTest.mutate(undefined, {
      onSuccess: (started) => (watchedId = started.id),
    });
</script>

<OnEvents
  onSpeedTestUpdate={events.onSpeedTestUpdate}
  onJobCreate={events.onJobCreate}
  onJobUpdate={events.onJobUpdate}
  onBackendCreate={events.onBackendCreate}
  onBackendDelete={events.onBackendDelete}
  onReconnect={events.onReconnect}
/>

{#if status.isError && !status.data}
  <Alert color="danger" size="small">
    <Stack gap={2} align="start">
      <Text size="small">{getReadableErrorMessage(status.error)}</Text>
      <Button
        size="small"
        color="secondary"
        loading={status.isFetching}
        onclick={() => status.refetch()}
      >
        {$t`Try again`}
      </Button>
    </Stack>
  </Alert>
{:else if isAvailable}
  <section
    aria-labelledby="{id}-title"
    class="border-dark/10 @container border-t pt-6"
  >
    <Stack gap={4}>
      <Stack gap={2}>
        <Heading id="{id}-title" tag="h3" size="tiny">
          {$t`Connection speed`}
        </Heading>
        <Text size="small">
          {$t`See how fast this server can upload to and download from FUTO Backups, with different numbers of connections. A test takes about a minute once it is your turn.`}
        </Text>
        <Text size="small" color="muted">
          {$t`It uses about 0.6 GB of data on a 100 Mbps connection, and more on faster ones. Your upload speed limit doesn't apply to it. Results are saved to your account, where FUTO support can see them.`}
        </Text>
      </Stack>

      <div role="status" class="sr-only">{announcement}</div>

      {#if running}
        <div class="bg-primary/5 rounded-xl p-4">
          <Text fontWeight="medium">{describeSpeedTestStep(running)}</Text>

          {#if running.live}
            <Text fontWeight="bold" class="mt-2 text-3xl tabular-nums md:text-3xl">
              {formatMeasuredSpeed(running.live.bitsPerSecond)}
            </Text>
            <Text size="small" color="muted" class="mb-3">
              {$plural(running.live.connections, {
                one: "With # connection",
                other: "With # connections",
              })}
            </Text>
            <ProgressBar
              {progress}
              aria-label={describeSpeedTestStep(running)}
              valueLabel={`${Math.round(progress * 100)}%`}
              size="small"
              stop={false}
              class="bg-primary-100 border-none"
            />
          {:else if running.state === "waiting"}
            <Text size="small" color="muted" class="mt-1">
              {[describeQueuePosition(running), describeQueueWait(running)]
                .filter(Boolean)
                .join(" ")}
            </Text>
          {/if}
        </div>
      {:else if problem}
        <Alert color={test?.state === "failed" ? "warning" : "info"} size="small">
          <Text size="small">{problem}</Text>
        </Alert>
      {/if}

      <div class="flex flex-wrap items-center gap-x-4 gap-y-2">
        <Button
          shape="round"
          color={running ? "secondary" : "primary"}
          loading={startTest.isPending || cancelTest.isPending}
          disabled={blockedBy !== null}
          aria-describedby={blockedBy ? `${id}-blocked` : undefined}
          onclick={() => (running ? cancelTest.mutate() : startAndWatch())}
        >
          {running ? $t`Cancel` : $t`Test connection speed`}
        </Button>
        <div aria-live="polite" class="min-w-0 basis-64 grow">
          {#if blockedBy}
            <Text id="{id}-blocked" size="small" color="muted">
              {describeSpeedTestBlocker(blockedBy)}
            </Text>
          {/if}
        </div>
      </div>

      {#if running?.upload}
        <SpeedTestSpeeds
          direction="upload"
          measured={running.upload}
          {connections}
        />
      {/if}

      {#if results.isError}
        <Alert color="danger" size="small">
          <Text size="small">{getReadableErrorMessage(results.error)}</Text>
        </Alert>
      {/if}

      {#if result && !running}
        <Stack gap={4} class="mt-2">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div>
              <Heading tag="h4" size="tiny">{$t`Last result`}</Heading>
              <Text size="small" color="muted">
                <RelativeTime time={result.createdAt} absolute />
              </Text>
            </div>
            {#if isSpeedTestShareable(result)}
              <Button
                shape="round"
                size="small"
                color="secondary"
                variant="outline"
                leadingIcon={mdiShareVariantOutline}
                onclick={() => handleShareSpeedTest(result)}
              >
                {$t`Share`}
              </Button>
            {/if}
          </div>

          <div class="grid gap-6 @lg:grid-cols-2">
            <SpeedTestSpeeds
              direction="upload"
              measured={result.upload}
              {connections}
            />
            <SpeedTestSpeeds
              direction="download"
              measured={result.download}
              {connections}
            />
          </div>

          {#if latencies.length > 0}
            <Stack gap={1}>
              {#each latencies as latency (latency)}
                <Text size="small" class="tabular-nums">{latency}</Text>
              {/each}
            </Stack>
          {/if}

          <Stack gap={1}>
            {#if result.trigger === "automatic"}
              <Text size="small" color="muted">
                {$t`This was a short automatic check. Run a test yourself to measure higher speeds and other numbers of connections.`}
              </Text>
            {:else if !isCurrentMeasured}
              <Text size="small" color="muted">
                {$plural(connections, {
                  one: "Backups use # connection now, which this test didn't measure.",
                  other:
                    "Backups use # connections now, which this test didn't measure.",
                })}
              </Text>
            {/if}
            <Text size="small" color="muted">
              {$t`Backups can be slower than this, because they also read and encrypt your files.`}
            </Text>
          </Stack>
        </Stack>
      {/if}
    </Stack>
  </section>
{/if}
