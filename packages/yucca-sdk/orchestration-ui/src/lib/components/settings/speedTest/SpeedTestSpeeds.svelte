<script lang="ts">
  import type { SpeedTestDirection, SpeedTestStagesDto } from "$lib/fetch-client";
  import {
    formatFastestSpeed,
    formatStageSpeed,
    getFastestStage,
  } from "$lib/utils/speedTest";
  import { Icon, Text } from "@immich/ui";
  import { mdiArrowDown, mdiArrowUp } from "@mdi/js";
  import { plural, t } from "svelte-i18n-lingui";

  type Props = {
    direction: SpeedTestDirection;
    measured: SpeedTestStagesDto | null;
    connections: number;
  };

  const maxBarHeightRem = 6;

  const { direction, measured, connections }: Props = $props();

  const name = $derived(direction === "upload" ? $t`Upload` : $t`Download`);
  const stages = $derived(measured?.stages ?? []);
  const fastest = $derived(getFastestStage(stages));

  const heightOf = (bitsPerSecond: number) =>
    `${(maxBarHeightRem * bitsPerSecond) / Math.max(1, fastest?.bitsPerSecond ?? 1)}rem`;
</script>

<div class="min-w-0">
  <div class="text-muted flex items-center gap-1">
    <Icon
      icon={direction === "upload" ? mdiArrowUp : mdiArrowDown}
      class="text-primary"
      aria-hidden="true"
    />
    <Text size="small" color="muted">{name}</Text>
  </div>

  {#if measured && fastest}
    <Text fontWeight="bold" class="text-3xl tabular-nums md:text-3xl">
      {formatFastestSpeed(measured)}
    </Text>

    {#if stages.length > 1}
      <ul
        aria-label={direction === "upload"
          ? $t`Upload speed for each number of connections`
          : $t`Download speed for each number of connections`}
        class="mt-4 grid auto-cols-[minmax(0,4.5rem)] grid-flow-col grid-rows-[auto_auto_auto] gap-x-2"
      >
        {#each stages as stage (stage.connections)}
          {@const speed = formatStageSpeed(stage, measured.maxBitsPerSecond)}
          {@const isCurrent = stage.connections === connections}
          <li class="row-span-3 grid grid-rows-subgrid text-center">
            <span class="sr-only">
              {isCurrent
                ? $t({
                    message: "{count} connections, your current setting: {speed}",
                    values: { count: stage.connections, speed },
                  })
                : $t({
                    message: "{count} connections: {speed}",
                    values: { count: stage.connections, speed },
                  })}
            </span>
            <div aria-hidden="true" class="self-end">
              <Text size="tiny" color={stage === fastest ? undefined : "muted"}>
                {speed}
              </Text>
              <div
                class={[
                  "mt-1 min-h-1 rounded-t-md",
                  stage === fastest ? "bg-primary" : "bg-primary/40",
                ]}
                style:height={heightOf(stage.bitsPerSecond)}
              ></div>
            </div>
            <Text
              size="small"
              aria-hidden="true"
              fontWeight={isCurrent ? "bold" : undefined}
              class="border-dark/20 border-t pt-1 tabular-nums"
            >
              {stage.connections}
            </Text>
            <Text
              size="tiny"
              color="primary"
              fontWeight="medium"
              aria-hidden="true"
            >
              {isCurrent ? $t`Current` : ""}
            </Text>
          </li>
        {/each}
      </ul>
      <Text size="tiny" color="muted" aria-hidden="true">{$t`connections`}</Text>
    {:else}
      <Text size="small" color="muted">
        {fastest.connections === connections
          ? $plural(fastest.connections, {
              one: "With # connection, your current setting",
              other: "With # connections, your current setting",
            })
          : $plural(fastest.connections, {
              one: "With # connection",
              other: "With # connections",
            })}
      </Text>
    {/if}
  {:else}
    <Text color="muted" class="mt-1">{$t`Not measured`}</Text>
  {/if}
</div>
