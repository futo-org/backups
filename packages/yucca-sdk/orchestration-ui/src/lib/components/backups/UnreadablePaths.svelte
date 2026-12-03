<script lang="ts">
  import type { JobUnreadablePathDto } from "$lib/fetch-client";
  import { Card, CardBody, Icon, Scrollable } from "@immich/ui";
  import { mdiAlertOutline } from "@mdi/js";
  import { plural } from "svelte-i18n-lingui";

  type Props = {
    paths: JobUnreadablePathDto[];
    color: "warning" | "danger";
  };

  const { paths, color }: Props = $props();

  const segments = (path: string) => path.split(/(?<=\/)/);
  const reason = (path: string, message: string) => message.split(`${path}: `).at(-1);
</script>

<Card {color}>
  <CardBody>
    <div class="flex gap-2">
      <Icon
        icon={mdiAlertOutline}
        size="1.5rem"
        class={color === "danger" ? "shrink-0 text-danger" : "shrink-0 text-warning"}
      />
      <details class="min-w-0 flex-1 self-center">
        <summary class="cursor-pointer">
          {$plural(paths.length, {
            one: "# file couldn't be read",
            other: "# files couldn't be read",
          })}
        </summary>
        <Scrollable class="mt-2 max-h-64">
          <ul class="flex flex-col gap-1 pe-2">
            {#each paths as { path, message } (path)}
              <li class="flex flex-col text-xs">
                <span class="ps-4 -indent-4 font-mono [overflow-wrap:anywhere]">
                  {#each segments(path) as segment, index (index)}{segment}<wbr />{/each}
                </span>
                <span class="ps-4 opacity-80">{reason(path, message)}</span>
              </li>
            {/each}
          </ul>
        </Scrollable>
      </details>
    </div>
  </CardBody>
</Card>
