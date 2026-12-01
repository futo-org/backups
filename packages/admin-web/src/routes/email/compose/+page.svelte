<script lang="ts">
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { createEmailCampaign, getEmailCampaign } from '$lib/api/fetch-client';
  import PageHeader from '$lib/components/PageHeader.svelte';
  import AudienceBuilder from '$lib/email/AudienceBuilder.svelte';
  import { emptyAudience, isAudienceEmpty } from '$lib/email/audience';
  import { clearDraft, emptyDraft, loadDraft, saveDraft, type EmailDraft } from '$lib/email/draft';
  import EmailPreview from '$lib/email/EmailPreview.svelte';
  import MarkdownEditor from '$lib/email/MarkdownEditor.svelte';
  import { handleError } from '$lib/utils/handle-error';
  import {
    Alert,
    Button,
    Card,
    CardBody,
    CardHeader,
    CardTitle,
    Field,
    HelperText,
    IconButton,
    Input,
    LoadingSpinner,
    modalManager,
    toastManager,
  } from '@immich/ui';
  import {
    mdiEyeOutline,
    mdiFileDocumentEditOutline,
    mdiHelpCircleOutline,
    mdiPencilOutline,
    mdiSend,
    mdiTestTube,
    mdiViewSplitVertical,
  } from '@mdi/js';
  import { onMount } from 'svelte';
  import ConfirmSendModal from './ConfirmSendModal.svelte';
  import SendTestModal from './SendTestModal.svelte';

  const SUBJECT_LIMIT = 200;

  let draft = $state<EmailDraft>(emptyDraft());
  let ready = $state(false);
  let count = $state<number | null>(0);
  let resolving = $state(false);
  let sending = $state(false);
  let layout = $state<'split' | 'write' | 'preview'>('split');
  let showHelp = $state(false);
  let resetGeneration = $state(0);

  const auth = $derived(page.data.auth);

  onMount(async () => {
    const userIds = page.url.searchParams.get('userIds')?.split(',').filter(Boolean) ?? [];
    const from = page.url.searchParams.get('from');
    if (from) {
      try {
        const { campaign } = await getEmailCampaign(from);
        draft = {
          subject: campaign.subject,
          preview: campaign.preview ?? '',
          markdown: campaign.markdown,
          audience: { ...emptyAudience(), ...campaign.audience } as EmailDraft['audience'],
        };
      } catch (error) {
        handleError(error, 'Failed to load the campaign to duplicate');
        draft = loadDraft() ?? emptyDraft();
      }
    } else if (userIds.length > 0) {
      draft = { ...(loadDraft() ?? emptyDraft()), audience: { ...emptyAudience(), userIds } };
    } else {
      draft = loadDraft() ?? emptyDraft();
    }
    ready = true;
  });

  $effect(() => {
    const snapshot = $state.snapshot(draft);
    if (ready) {
      saveDraft(snapshot);
    }
  });

  const problems = $derived.by(() => {
    const list: string[] = [];
    if (!draft.subject.trim()) {
      list.push('Add a subject.');
    }
    if (!draft.markdown.trim()) {
      list.push('Write a message.');
    }
    if (isAudienceEmpty(draft.audience)) {
      list.push('Choose recipients.');
    } else if (count === 0 && !resolving) {
      list.push('The audience has no recipients.');
    }
    return list;
  });

  const canSend = $derived(problems.length === 0 && !resolving && count !== null && count > 0 && !sending);

  const sendTest = async () => {
    const sentTo = await modalManager.show(SendTestModal, {
      subject: draft.subject.trim() || '(no subject)',
      markdown: draft.markdown,
      preview: draft.preview,
      defaultTo: auth?.email ?? '',
      defaultName: auth?.name ?? '',
    });
    if (sentTo) {
      toastManager.success(`Test sent to ${sentTo}`);
    }
  };

  const send = async () => {
    if (!canSend || count === null) {
      return;
    }
    const expected = count;
    const confirmed = await modalManager.show(ConfirmSendModal, {
      subject: draft.subject.trim(),
      audience: $state.snapshot(draft.audience),
      count: expected,
    });
    if (!confirmed) {
      return;
    }
    sending = true;
    try {
      const { campaign } = await createEmailCampaign({
        subject: draft.subject.trim(),
        markdown: draft.markdown,
        audience: $state.snapshot(draft.audience),
        expectedRecipientCount: expected,
        ...(draft.preview.trim() ? { preview: draft.preview.trim() } : {}),
      });
      clearDraft();
      toastManager.success('Sending started');
      await goto(`/email/campaigns/${campaign.id}`);
    } catch (error) {
      handleError(error, 'Failed to send the campaign');
    } finally {
      sending = false;
    }
  };

  const reset = async () => {
    const confirmed = await modalManager.showDialog({
      title: 'Start over',
      prompt: 'Discard the subject, message and recipients of this draft?',
      confirmText: 'Discard',
      confirmColor: 'danger',
    });
    if (confirmed) {
      clearDraft();
      draft = emptyDraft();
      resetGeneration++;
      await goto('/email/compose', { replaceState: true });
    }
  };

  const previewRecipient = $derived(auth?.email ? { email: auth.email, name: auth.name ?? '' } : undefined);
</script>

<PageHeader
  title="Compose email"
  description="Write in Markdown, preview exactly what recipients get, and send to any mix of users and addresses."
>
  {#snippet actions()}
    <Button variant="ghost" color="secondary" leadingIcon={mdiFileDocumentEditOutline} onclick={reset}
      >Start over</Button
    >
    <Button variant="outline" leadingIcon={mdiTestTube} onclick={sendTest} disabled={!draft.markdown.trim()}>
      Send test
    </Button>
    <Button leadingIcon={mdiSend} onclick={send} disabled={!canSend} loading={sending}>
      Send{count ? ` to ${count}` : ''}
    </Button>
  {/snippet}
</PageHeader>

{#if !ready}
  <div class="flex justify-center p-12"><LoadingSpinner /></div>
{:else}
  <div class="flex flex-col gap-6">
    <Card>
      <CardHeader><CardTitle>Recipients</CardTitle></CardHeader>
      <CardBody>
        {#key resetGeneration}
          <AudienceBuilder bind:audience={draft.audience} bind:count bind:resolving />
        {/key}
      </CardBody>
    </Card>

    <Card>
      <CardHeader>
        <div class="flex items-center justify-between gap-2">
          <CardTitle>Message</CardTitle>
          <div class="flex items-center gap-1">
            <IconButton
              icon={mdiHelpCircleOutline}
              aria-label="Formatting help"
              title="Formatting help"
              size="small"
              variant={showHelp ? 'filled' : 'ghost'}
              color="secondary"
              onclick={() => (showHelp = !showHelp)}
            />
            <span class="mx-1 h-5 w-px bg-gray-300 dark:bg-gray-700" aria-hidden="true"></span>
            <IconButton
              icon={mdiPencilOutline}
              aria-label="Editor only"
              title="Editor only"
              size="small"
              variant={layout === 'write' ? 'filled' : 'ghost'}
              color="secondary"
              onclick={() => (layout = 'write')}
            />
            <IconButton
              icon={mdiViewSplitVertical}
              aria-label="Side by side"
              title="Side by side"
              size="small"
              variant={layout === 'split' ? 'filled' : 'ghost'}
              color="secondary"
              class="hidden lg:inline-flex"
              onclick={() => (layout = 'split')}
            />
            <IconButton
              icon={mdiEyeOutline}
              aria-label="Preview only"
              title="Preview only"
              size="small"
              variant={layout === 'preview' ? 'filled' : 'ghost'}
              color="secondary"
              onclick={() => (layout = 'preview')}
            />
          </div>
        </div>
      </CardHeader>
      <CardBody>
        <div class="mb-4 grid gap-4 md:grid-cols-2">
          <Field label="Subject" required>
            <Input bind:value={draft.subject} maxlength={SUBJECT_LIMIT} placeholder="What's new in FUTO Backups" />
            <HelperText>{draft.subject.length}/{SUBJECT_LIMIT} · variables work here too</HelperText>
          </Field>
          <Field
            label="Inbox preview text"
            description="Shown after the subject in most inboxes. Defaults to the subject."
          >
            <Input bind:value={draft.preview} maxlength={200} />
          </Field>
        </div>

        {#if showHelp}
          <Alert color="info" size="small" class="mb-4" title="Formatting">
            <ul class="list-disc pl-5">
              <li><code>**bold**</code>, <code>_italic_</code>, <code>~~strike~~</code>, <code>`code`</code></li>
              <li>
                <code>## Heading</code>, <code>&gt; quote</code>, <code>- list</code>, <code>1. list</code>,
                <code>---</code>
              </li>
              <li>
                <code>[text](https://…)</code> link, <code>[text](https://… "button")</code> call-to-action button
              </li>
              <li>
                <code>{'{{name}}'}</code>, <code>{'{{email}}'}</code>, and <code>{'{{name|fallback}}'}</code> for recipients
                without a name (pasted addresses)
              </li>
              <li>Raw HTML is shown as text; only http(s) and mailto links are kept.</li>
            </ul>
          </Alert>
        {/if}

        <div class="grid gap-4 {layout === 'split' ? 'lg:grid-cols-2' : ''}">
          {#if layout !== 'preview'}
            <MarkdownEditor bind:value={draft.markdown} />
          {/if}
          {#if layout !== 'write'}
            <EmailPreview
              subject={draft.subject}
              markdown={draft.markdown}
              preview={draft.preview}
              recipient={previewRecipient}
            />
          {/if}
        </div>
      </CardBody>
    </Card>

    {#if problems.length > 0}
      <Alert color="secondary" size="small">
        <ul class="list-disc pl-5">
          {#each problems as problem (problem)}<li>{problem}</li>{/each}
        </ul>
      </Alert>
    {/if}

    <div class="flex justify-end gap-2">
      <Button variant="outline" leadingIcon={mdiTestTube} onclick={sendTest} disabled={!draft.markdown.trim()}>
        Send test
      </Button>
      <Button leadingIcon={mdiSend} onclick={send} disabled={!canSend} loading={sending}>
        Send{count ? ` to ${count}` : ''}
      </Button>
    </div>
  </div>
{/if}
