<script lang="ts">
  import StackListItem from "$lib/components/ui/StackListItem.svelte";
  import RelativeTime from "$lib/components/util/RelativeTime.svelte";
  import type { SnapshotDto } from "$lib/fetch-client";
  import { getSnapshotActions } from "$lib/services/snapshot.service";
  import FormatBytes from "$lib/components/util/FormatBytes.svelte";
  import { Icon } from "@immich/ui";
  import { mdiHistory } from "@mdi/js";
  import { DateTime } from "luxon";
  import { t, plural } from "svelte-i18n-lingui";

  type Props = {
    repositoryId: string;
    snapshot: SnapshotDto;
    immich?: boolean;
    restoreOnly?: boolean;
  };

  const {
    repositoryId,
    snapshot,
    immich = false,
    restoreOnly = false,
  }: Props = $props();
  const { Restore, Rollback, Delete } = $derived(
    getSnapshotActions(repositoryId, snapshot, $t, immich, restoreOnly),
  );

  const title = $derived(
    DateTime.fromISO(snapshot.time).toLocaleString(DateTime.DATE_FULL),
  );

  const filesAdded = $derived(
    (snapshot.summary?.filesNew ?? 0) + (snapshot.summary?.filesChanged ?? 0),
  );
</script>

<StackListItem {title} actions={[Restore, Rollback, Delete]}>
  {#snippet icon()}
    <Icon icon={mdiHistory} />
  {/snippet}

  <RelativeTime time={snapshot.time} />

  {#if snapshot.summary}
    &middot;
    {$plural(snapshot.summary.totalFiles, {
      one: "# file",
      other: "# files",
    })} &middot;
    <FormatBytes bytes={snapshot.summary.totalBytes} />

    {#if filesAdded > 0}
      &middot; {$plural(filesAdded, {
        one: "+# file",
        other: "+# files",
      })}
    {/if}
    {#if snapshot.summary.dataAdded > 0}
      &middot; <FormatBytes bytes={snapshot.summary.dataAdded} />
      {$t`uploaded`}
    {/if}
  {/if}
</StackListItem>
