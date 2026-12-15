<script lang="ts">
  import FormatStorageMonths from "$lib/components/FormatStorageMonths.svelte";
  import { formatDate } from "$lib/utils/format";
  import {
    Breadcrumbs,
    Field,
    Heading,
    Select,
    Stack,
    Table,
    TableBody,
    TableCell,
    TableHeader,
    TableHeading,
    TableRow,
    Text,
  } from "@immich/ui";
  import { untrack } from "svelte";
  import { t } from "svelte-i18n-lingui";

  const { data } = $props();

  let selected = $state(untrack(() => data.period));
  const period = $derived(
    data.periods.find(({ periodStart }) => periodStart === selected) ??
      data.periods.at(0),
  );

  const options = $derived(
    data.periods.map(({ periodStart, periodEnd }) => ({
      value: periodStart,
      label: $t`${formatDate(periodStart)} to ${formatDate(periodEnd)}`,
    })),
  );
</script>

<svelte:head
  ><title>{$t`Usage by day`} &middot; FUTO Backups</title></svelte:head
>

<Stack gap={6}>
  <Stack gap={2}>
    <Breadcrumbs
      aria-label={$t`Breadcrumbs`}
      items={[
        { title: $t`Billing`, href: "/dashboard/billing" },
        { title: $t`Usage by day` },
      ]}
    />
    <Heading tag="h1" size="medium">{$t`Usage by day`}</Heading>
  </Stack>

  {#if period}
    <Field label={$t`Billing period (UTC)`}>
      <Select
        {options}
        value={period.periodStart}
        onChange={(value) => (selected = value)}
      />
    </Field>

    <Table>
      <TableHeader>
        <TableHeading>{$t`Day (UTC)`}</TableHeading>
        <TableHeading>{$t`Usage`}</TableHeading>
      </TableHeader>
      <TableBody>
        {#each period.usage as { day, megabyteMonths } (day)}
          <TableRow>
            <TableCell>{formatDate(day)}</TableCell>
            <TableCell><FormatStorageMonths {megabyteMonths} /></TableCell>
          </TableRow>
        {/each}
      </TableBody>
    </Table>
  {:else}
    <Text>{$t`No usage recorded yet.`}</Text>
  {/if}
</Stack>
