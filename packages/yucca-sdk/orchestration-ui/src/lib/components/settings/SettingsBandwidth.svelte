<script lang="ts">
  import Accordion from "$lib/components/ui/Accordion.svelte";
  import {
    defaultQuietHoursEnd,
    defaultQuietHoursStart,
    formatAutomaticConnections,
    toBandwidthDto,
    toBandwidthForm,
    toBytesPerSec,
    toConnectionsOverride,
    useConfig,
    useUpdateConfig,
  } from "$lib/services/config.service";
  import { getReadableErrorMessage } from "$lib/utils/handle-error";
  import {
    Alert,
    Button,
    Field,
    HStack,
    LoadingSpinner,
    NumberInput,
    Select,
    Stack,
    Switch,
    Text,
  } from "@immich/ui";
  import { mdiSpeedometerSlow } from "@mdi/js";
  import { t } from "svelte-i18n-lingui";
  import SpeedTest from "./speedTest/SpeedTest.svelte";

  const hours = Array.from({ length: 24 }, (_, hour) => ({
    value: `${String(hour).padStart(2, "0")}:00`,
    label: `${String(hour).padStart(2, "0")}:00`,
  }));

  const config = useConfig();
  const mutation = useUpdateConfig();

  let mbps = $state<number>();
  let quiet = $state(false);
  let quietStart = $state(defaultQuietHoursStart);
  let quietEnd = $state(defaultQuietHoursEnd);
  let connections = $state<number>();
  let loaded = false;

  const load = () => {
    if (!config.data) {
      return;
    }

    ({ mbps, quiet, quietStart, quietEnd } = toBandwidthForm(
      config.data.bandwidth,
    ));
    connections = config.data.connections.override ?? undefined;
  };

  $effect(() => {
    if (loaded || !config.data) {
      return;
    }

    loaded = true;
    load();
  });

  const limited = $derived(toBytesPerSec(mbps) > 0);

  const onSave = () => {
    if (!config.data) {
      return;
    }

    mutation.mutate({
      bandwidth: toBandwidthDto({ mbps, quiet, quietStart, quietEnd }),
      connections: toConnectionsOverride(connections, config.data.connections),
    });
  };
</script>

<Accordion
  title={$t`Bandwidth`}
  subtitle={$t`Manage how fast backups upload.`}
  icon={mdiSpeedometerSlow}
>
  <Stack gap={4} class="pt-2">
    {#if config.isLoading}
      <LoadingSpinner />
    {:else if config.isError}
      <Alert color="danger"
        >{getReadableErrorMessage(config.error)}</Alert
      >
    {:else}
      <Field
        label={$t`Upload speed`}
        description={$t`Slow down backup uploads without affecting restores. Leave empty for no limit.`}
        color="primary"
      >
        <NumberInput
          bind:value={mbps}
          min={0}
          step={1}
          placeholder={$t`No limit`}
          trailingText="Mbps"
        />
      </Field>

      <Field
        label={$t`Full speed during quiet hours`}
        description={$t`Lift the limit while you are asleep.`}
        color="primary"
        disabled={!limited}
      >
        <Switch bind:checked={quiet} />
      </Field>

      {#if limited && quiet}
        <div>
          <HStack gap={4}>
            <Field label={$t`From`} color="primary">
              <Select
                options={hours}
                value={quietStart}
                onChange={(value) => (quietStart = value)}
              />
            </Field>
            <Field label={$t`Until`} color="primary">
              <Select
                options={hours}
                value={quietEnd}
                onChange={(value) => (quietEnd = value)}
              />
            </Field>
          </HStack>

          <div aria-live="polite">
            {#if quietStart === quietEnd}
              <Text size="small" color="muted" class="mt-4">
                {$t`With the same start and end time, the limit never applies.`}
              </Text>
            {/if}
          </div>
        </div>
      {/if}

      {#if config.data}
        <Field
          label={$t`Upload connections`}
          description={$t`Parallel uploads to storage. Raise on fast links, lower if your network or disk is struggling. Leave empty for automatic.`}
          color="primary"
        >
          <NumberInput
            bind:value={connections}
            min={config.data.connections.min}
            max={config.data.connections.max}
            step={1}
            placeholder={$t({
              message: "Automatic ({count})",
              values: {
                count: formatAutomaticConnections(config.data.connections),
              },
            })}
          />
        </Field>
      {/if}

      <HStack gap={2} class="justify-end">
        <Button
          shape="round"
          color="secondary"
          disabled={mutation.isPending}
          onclick={load}
        >
          {$t`Reset`}
        </Button>
        <Button shape="round" loading={mutation.isPending} onclick={onSave}>
          {$t`Save`}
        </Button>
      </HStack>

      <SpeedTest />
    {/if}
  </Stack>
</Accordion>
