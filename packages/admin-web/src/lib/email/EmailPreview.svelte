<script lang="ts">
  import { previewEmail, type EmailCategory, type EmailPreviewResponseDto } from '$lib/api/fetch-client';
  import { errorMessage } from '$lib/utils/handle-error';
  import { Alert, IconButton, LoadingSpinner, Text } from '@immich/ui';
  import { mdiCellphone, mdiLanguageHtml5, mdiMonitor, mdiTextBoxOutline } from '@mdi/js';

  type Props = {
    subject: string;
    markdown: string;
    preview?: string;
    category?: EmailCategory | null;
    recipient?: { name: string; email: string };
    debounceMs?: number;
  };

  const { subject, markdown, preview = '', category = null, recipient, debounceMs = 350 }: Props = $props();

  let rendered = $state<EmailPreviewResponseDto | null>(null);
  let error = $state<string | null>(null);
  let loading = $state(false);
  let view = $state<'html' | 'text'>('html');
  let width = $state<'desktop' | 'mobile'>('desktop');

  const srcdoc = $derived(rendered?.html.replace(/<head>/i, '<head><base target="_blank">') ?? '');

  $effect(() => {
    const request = {
      subject: subject.trim() || '(no subject)',
      markdown,
      category: category ?? 'transactional',
      ...(preview.trim() ? { preview: preview.trim() } : {}),
      ...(recipient ? { recipient } : {}),
    };
    let cancelled = false;
    const timer = setTimeout(async () => {
      loading = true;
      try {
        const result = await previewEmail(request);
        if (!cancelled) {
          rendered = result;
          error = null;
        }
      } catch (caught) {
        if (!cancelled) {
          error = errorMessage(caught, 'Preview failed');
        }
      } finally {
        if (!cancelled) {
          loading = false;
        }
      }
    }, debounceMs);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  });
</script>

<div class="flex h-full flex-col overflow-hidden rounded-xl border border-gray-300 dark:border-gray-700">
  <div class="flex items-center gap-2 border-b border-gray-300 bg-subtle p-1 pl-3 dark:border-gray-700">
    <div class="min-w-0 flex-1">
      <Text size="small" class="truncate" title={rendered?.subject}>
        <span class="text-muted">Subject:</span>
        {rendered?.subject ?? '…'}
      </Text>
    </div>
    {#if loading}
      <LoadingSpinner size="small" />
    {/if}
    <IconButton
      icon={mdiLanguageHtml5}
      aria-label="HTML view"
      title="HTML"
      size="small"
      variant={view === 'html' ? 'filled' : 'ghost'}
      color="secondary"
      onclick={() => (view = 'html')}
    />
    <IconButton
      icon={mdiTextBoxOutline}
      aria-label="Plain-text view"
      title="Plain text"
      size="small"
      variant={view === 'text' ? 'filled' : 'ghost'}
      color="secondary"
      onclick={() => (view = 'text')}
    />
    <span class="mx-1 h-5 w-px bg-gray-300 dark:bg-gray-700" aria-hidden="true"></span>
    <IconButton
      icon={mdiMonitor}
      aria-label="Desktop width"
      title="Desktop"
      size="small"
      variant={width === 'desktop' ? 'filled' : 'ghost'}
      color="secondary"
      onclick={() => (width = 'desktop')}
    />
    <IconButton
      icon={mdiCellphone}
      aria-label="Mobile width"
      title="Mobile"
      size="small"
      variant={width === 'mobile' ? 'filled' : 'ghost'}
      color="secondary"
      onclick={() => (width = 'mobile')}
    />
  </div>

  {#if error}
    <div class="p-3"><Alert color="danger" size="small" title="Preview failed">{error}</Alert></div>
  {/if}

  <div class="flex min-h-[32rem] flex-1 justify-center overflow-auto bg-gray-100 p-3 dark:bg-gray-900">
    {#if rendered}
      {#if view === 'html'}
        <iframe
          title="Email preview"
          sandbox="allow-popups allow-popups-to-escape-sandbox"
          {srcdoc}
          class="h-full min-h-[32rem] rounded-lg bg-white shadow-sm transition-[width] {width === 'mobile'
            ? 'w-[375px]'
            : 'w-full'}"
        ></iframe>
      {:else}
        <pre
          class="h-full w-full overflow-auto rounded-lg bg-white p-4 font-mono text-sm whitespace-pre-wrap text-gray-800 shadow-sm {width ===
          'mobile'
            ? 'max-w-[375px]'
            : ''}">{rendered.text}</pre>
      {/if}
    {:else}
      <LoadingSpinner />
    {/if}
  </div>
</div>
