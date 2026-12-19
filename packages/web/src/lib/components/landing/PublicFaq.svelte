<script lang="ts">
  import { Icon } from "@immich/ui";
  import { mdiChevronDown } from "@mdi/js";

  type Props = { questions: { question: string; answer: string }[] };

  const { questions }: Props = $props();
</script>

<div
  class="divide-y divide-gray-200 border-y border-gray-200 dark:divide-gray-800 dark:border-gray-800"
>
  {#each questions as { question, answer }, index (question)}
    <details class="group py-5" open={index === 0}>
      <summary
        class="flex cursor-pointer list-none items-center justify-between gap-4 text-lg font-semibold"
      >
        {question}<Icon
          icon={mdiChevronDown}
          size="22"
          class="shrink-0 transition group-open:rotate-180"
        />
      </summary>
      <p class="mt-3 text-gray-600 dark:text-gray-400">{answer}</p>
    </details>
  {/each}
</div>
