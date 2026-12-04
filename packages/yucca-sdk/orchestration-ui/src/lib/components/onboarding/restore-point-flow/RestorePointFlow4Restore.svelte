<script lang="ts">
  import { modalIcon } from "$lib/host";
  import OnEvents from "$lib/components/util/OnEvents.svelte";
  import {
    getJobProgress,
    getRemainingText,
    isJobFinished,
    isJobSucceeded,
    useJob,
    useJobEventHandler,
    type JobUpdateEvent,
  } from "$lib/services/job.service";
  import { now } from "$lib/utils/now";
  import {
    Alert,
    Button,
    HStack,
    Modal,
    ModalBody,
    ModalFooter,
    ProgressBar,
    Stack,
    Text,
  } from "@immich/ui";
  import { t } from "svelte-i18n-lingui";

  type Props = {
    onFinish: () => void;

    jobId: string;
  };

  const { onFinish, jobId }: Props = $props();

  // svelte-ignore state_referenced_locally
  const jobQuery = useJob(jobId);
  const job = $derived(jobQuery.data);
  const succeeded = $derived(isJobSucceeded(job?.status));
  const progress = $derived(getJobProgress(job));
  const errors = $derived(job?.outcome?.errors ?? []);
  const currentFiles = $derived(jobQuery.data?.progress?.currentFiles ?? []);
  const jobEventHandler = useJobEventHandler();

  const onJobUpdate = (event: JobUpdateEvent) => {
    jobEventHandler.onJobUpdate(event);
    if (event.data.jobId === jobId && (event.data.job.status === "complete" || event.data.job.status === "warn")) {
      onFinish();
    }
  };
</script>

<OnEvents {onJobUpdate} onJobTick={jobEventHandler.onJobTick} />

<Modal icon={modalIcon()} focusOnOpen
  title={job?.status === "cancelled"
    ? $t`Restore cancelled`
    : errors.length > 0 || job?.status === "failed"
      ? $t`Restore failed`
      : succeeded
        ? $t`Restore complete`
        : $t`Restoring`}
  size="small"
  onClose={isJobFinished(job?.status) ? onFinish : undefined}
>
  <ModalBody>
    <Stack gap={2}>
      {#each errors as error}
        <Alert color="danger">{error}</Alert>
      {/each}

      <ProgressBar
        {progress}
        aria-label={$t`Restore progress`}
        valueLabel={jobQuery.data?.progress?.scanning
          ? $t`Preparing restore`
          : `${Math.round(progress * 100)}%`}
        size="large"
        stop={false}
      >
        <Text
          size="small"
          class={progress > 0.5 ? "text-light" : "text-dark"}
        >
          {getRemainingText(jobQuery.data?.progress, $now)}
        </Text>
      </ProgressBar>

      {#if currentFiles.length > 0}
        <Stack gap={1}>
          {#each currentFiles as file}
            <Text size="tiny" class="break-all">{file}</Text>
          {/each}
        </Stack>
      {/if}
    </Stack>
  </ModalBody>
  {#if succeeded}
    <ModalFooter>
      <HStack>
        <Button onclick={onFinish}>{$t`Continue`}</Button>
      </HStack>
    </ModalFooter>
  {/if}
</Modal>
