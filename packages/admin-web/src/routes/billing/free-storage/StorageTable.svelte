<script lang="ts">
  import type { Snippet } from 'svelte';
  const { headings, children }: { headings: string[]; children: Snippet } = $props();
</script>

<div class="storage-table">
  <table class="w-full text-left text-sm tabular-nums">
    <thead class="bg-zinc-100/80 text-[13px] text-slate-600 dark:bg-white/5 dark:text-slate-300">
      <tr
        >{#each headings as heading (heading)}<th scope="col">{heading}</th>{/each}</tr
      >
    </thead>
    <tbody>{@render children()}</tbody>
  </table>
</div>

<style>
  .storage-table {
    container-type: inline-size;
  }
  table {
    border-collapse: separate;
    border-spacing: 0;
  }
  th,
  tbody :global(td) {
    padding: 0.75rem 1rem;
    vertical-align: middle;
  }
  th {
    font-weight: 600;
    white-space: nowrap;
  }
  tbody :global(td) {
    border-top: 1px solid color-mix(in srgb, currentColor 16%, transparent);
    padding-block: 1rem;
  }
  tbody :global(tr:hover) {
    background: color-mix(in srgb, currentColor 2%, transparent);
  }
  tbody :global(td:first-child) {
    overflow-wrap: anywhere;
  }
  @container (min-width: 55rem) {
    table {
      overflow: hidden;
      border-radius: 0.75rem;
      border: 1px solid color-mix(in srgb, currentColor 16%, transparent);
    }
    th:last-child,
    tbody :global(td:last-child) {
      width: 1%;
      white-space: nowrap;
    }
  }
  @container (max-width: 54.999rem) {
    thead {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip-path: inset(50%);
    }
    table,
    tbody {
      display: block;
    }
    tbody {
      display: grid;
      gap: 0.75rem;
    }
    tbody :global(tr) {
      display: grid;
      grid-template-columns: 1fr 1fr;
      align-items: start;
      gap: 0.75rem;
      border-radius: 0.75rem;
      border: 1px solid color-mix(in srgb, currentColor 16%, transparent);
      padding: 1rem;
    }
    tbody :global(td) {
      display: block;
      min-width: 0;
      border: 0;
      padding: 0;
    }
    tbody :global(td:first-child) {
      grid-column: span 2;
      border-bottom: 1px solid color-mix(in srgb, currentColor 16%, transparent);
      padding-bottom: 0.75rem;
    }
    tbody :global(td[data-label])::before {
      content: attr(data-label);
      margin-bottom: 0.125rem;
      display: block;
      font-size: 0.75rem;
      opacity: 0.7;
    }
    tbody :global(td:last-child) {
      align-self: end;
    }
    tbody :global(td:empty) {
      display: none;
    }
  }
</style>
