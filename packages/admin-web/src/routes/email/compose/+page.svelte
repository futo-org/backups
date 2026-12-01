<script lang="ts">
  import { beforeNavigate, goto } from '$app/navigation';
  import { page } from '$app/state';
  import {
    createEmailCampaign,
    createEmailDraft,
    deleteEmailCampaign,
    getEmailCampaign,
    sendEmailDraft,
    updateEmailDraft,
    type EmailCampaignDto,
  } from '$lib/api/fetch-client';
  import PageHeader from '$lib/components/PageHeader.svelte';
  import AudienceBuilder from '$lib/email/AudienceBuilder.svelte';
  import { emptyAudience, isAudienceEmpty } from '$lib/email/audience';
  import CategoryPicker from '$lib/email/CategoryPicker.svelte';
  import { clearDraft, emptyDraft, loadDraft, saveDraft, type EmailDraft } from '$lib/email/draft';
  import EmailPreview from '$lib/email/EmailPreview.svelte';
  import MarkdownEditor from '$lib/email/MarkdownEditor.svelte';
  import { formatRelative } from '$lib/utils/format';
  import { handleError } from '$lib/utils/handle-error';
  import {
    Alert,
    Badge,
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
    Text,
    toastManager,
  } from '@immich/ui';
  import {
    mdiContentSaveOutline,
    mdiDeleteOutline,
    mdiEyeOutline,
    mdiFileDocumentEditOutline,
    mdiHelpCircleOutline,
    mdiPencilOutline,
    mdiSend,
    mdiTestTube,
    mdiViewSplitVertical,
  } from '@mdi/js';
  import { untrack } from 'svelte';
  import ConfirmSendModal from './ConfirmSendModal.svelte';
  import SendTestModal from './SendTestModal.svelte';

  const SUBJECT_LIMIT = 200;

  let draft = $state<EmailDraft>(emptyDraft());
  let draftId = $state<string | null>(null);
  let savedAt = $state<string | null>(null);
  let savedSnapshot = $state('');
  let ready = $state(false);
  let count = $state<number | null>(0);
  let resolving = $state(false);
  let withoutInvite = $state(0);
  let sending = $state(false);
  let saving = $state(false);
  let layout = $state<'split' | 'write' | 'preview'>('split');
  let showHelp = $state(false);
  let resetGeneration = $state(0);

  const auth = $derived(page.data.auth);
  const usesInvite = $derived(
    /\{\{\s*(?:inviteCode|inviteUrl)\b/.test(`${draft.subject} ${draft.preview} ${draft.markdown}`),
  );
  const dirty = $derived(draftId !== null && JSON.stringify(draft) !== savedSnapshot);

  const fromCampaign = (campaign: EmailCampaignDto): EmailDraft => ({
    category: campaign.category,
    subject: campaign.subject,
    preview: campaign.preview ?? '',
    markdown: campaign.markdown,
    audience: { ...emptyAudience(), ...campaign.audience } as EmailDraft['audience'],
  });

  const QUERY_KEYS = ['draft', 'from', 'userIds'];
  const keyOf = (params: URLSearchParams) => QUERY_KEYS.map((name) => `${name}=${params.get(name) ?? ''}`).join('&');
  const queryKey = $derived(keyOf(page.url.searchParams));
  let loadedKey: string | null = null;
  let loadGeneration = 0;

  const initialize = async (params: URLSearchParams) => {
    const generation = ++loadGeneration;
    const userIds = params.get('userIds')?.split(',').filter(Boolean) ?? [];
    const from = params.get('from');
    const serverDraft = params.get('draft');
    ready = false;
    draftId = null;
    savedAt = null;
    savedSnapshot = '';
    let next: EmailDraft;
    let opened: EmailCampaignDto | null = null;
    try {
      if (serverDraft) {
        opened = (await getEmailCampaign(serverDraft)).campaign;
        next = fromCampaign(opened);
      } else if (from) {
        next = fromCampaign((await getEmailCampaign(from)).campaign);
      } else if (userIds.length > 0) {
        next = { ...(loadDraft() ?? emptyDraft()), audience: { ...emptyAudience(), userIds } };
      } else {
        next = loadDraft() ?? emptyDraft();
      }
    } catch (error) {
      if (generation !== loadGeneration) {
        return;
      }
      handleError(error, serverDraft ? 'Failed to open the draft' : 'Failed to load the campaign to duplicate');
      next = loadDraft() ?? emptyDraft();
    }
    if (generation !== loadGeneration) {
      return;
    }
    if (opened && opened.status !== 'draft') {
      toastManager.warning('Only drafts can be edited; unschedule a campaign first to change it.');
      await goto(`/email/campaigns/${opened.id}`, { replaceState: true });
      return;
    }
    draft = next;
    if (opened) {
      draftId = opened.id;
      savedAt = opened.updatedAt;
      savedSnapshot = JSON.stringify(next);
    }
    resetGeneration++;
    ready = true;
  };

  $effect(() => {
    const key = queryKey;
    if (key === loadedKey) {
      return;
    }
    loadedKey = key;
    untrack(() => void initialize(new URLSearchParams(page.url.searchParams)));
  });

  beforeNavigate((navigation) => {
    if (!dirty) {
      return;
    }
    if (navigation.willUnload) {
      navigation.cancel();
      return;
    }
    if (!confirm('This draft has unsaved changes. Leave and discard them?')) {
      navigation.cancel();
    }
  });

  $effect(() => {
    const snapshot = $state.snapshot(draft);
    if (ready && draftId === null) {
      saveDraft(snapshot);
    }
  });

  const problems = $derived.by(() => {
    const list: string[] = [];
    if (!draft.category) {
      list.push('Choose whether this email is transactional or marketing.');
    }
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
    if (usesInvite && withoutInvite > 0 && !resolving) {
      list.push(
        `${withoutInvite} recipient(s) have no pending invite, so their invite code or button would be empty. ` +
          'Send invite emails to the pending allowlist only.',
      );
    }
    return list;
  });

  const canSend = $derived(
    ready && problems.length === 0 && !resolving && count !== null && count > 0 && !sending && !saving,
  );

  const bodyOf = (snapshot: EmailDraft) => ({
    category: snapshot.category,
    subject: snapshot.subject,
    markdown: snapshot.markdown,
    audience: snapshot.audience,
    ...(snapshot.preview.trim() ? { preview: snapshot.preview.trim() } : {}),
  });

  const draftBody = () => bodyOf($state.snapshot(draft));

  const persistDraft = async () => {
    const snapshot = $state.snapshot(draft);
    const { campaign } = draftId
      ? await updateEmailDraft(draftId, bodyOf(snapshot))
      : await createEmailDraft(bodyOf(snapshot));
    savedAt = campaign.updatedAt;
    savedSnapshot = JSON.stringify(snapshot);
    if (!draftId) {
      clearDraft();
      draftId = campaign.id;
      loadedKey = keyOf(new URLSearchParams({ draft: campaign.id }));
      await goto(`/email/compose?draft=${campaign.id}`, { replaceState: true, keepFocus: true, noScroll: true });
    }
    return campaign.id;
  };

  const save = async () => {
    if (!ready) {
      return;
    }
    saving = true;
    try {
      await persistDraft();
      toastManager.success('Draft saved');
    } catch (error) {
      handleError(error, 'Failed to save the draft');
    } finally {
      saving = false;
    }
  };

  const sendTest = async () => {
    if (!ready) {
      return;
    }
    const sentTo = await modalManager.show(SendTestModal, {
      subject: draft.subject.trim() || '(no subject)',
      markdown: draft.markdown,
      preview: draft.preview,
      category: draft.category ?? 'transactional',
      defaultTo: auth?.email ?? '',
      defaultName: auth?.name ?? '',
    });
    if (sentTo) {
      toastManager.success(`Test sent to ${sentTo}`);
    }
  };

  const send = async () => {
    if (!canSend || count === null || !draft.category) {
      return;
    }
    const expected = count;
    const category = draft.category;
    const result = await modalManager.show(ConfirmSendModal, {
      subject: draft.subject.trim(),
      audience: $state.snapshot(draft.audience),
      category,
      count: expected,
    });
    if (!result) {
      return;
    }
    sending = true;
    try {
      const send = {
        expectedRecipientCount: expected,
        ...(result.scheduledAt ? { scheduledAt: result.scheduledAt } : {}),
      };
      const { campaign } = draftId
        ? await sendEmailDraft(await persistDraft(), send)
        : await createEmailCampaign({ ...draftBody(), category, subject: draft.subject.trim(), ...send });
      clearDraft();
      toastManager.success(result.scheduledAt ? 'Campaign scheduled' : 'Sending started');
      await goto(`/email/campaigns/${campaign.id}`);
    } catch (error) {
      handleError(error, result.scheduledAt ? 'Failed to schedule the campaign' : 'Failed to send the campaign');
    } finally {
      sending = false;
    }
  };

  const discard = async () => {
    if (!ready) {
      return;
    }
    const confirmed = await modalManager.showDialog({
      title: draftId ? 'Delete draft' : 'Start over',
      prompt: draftId
        ? 'Delete this saved draft? This cannot be undone.'
        : 'Discard the subject, message and recipients of this draft?',
      confirmText: draftId ? 'Delete' : 'Discard',
      confirmColor: 'danger',
    });
    if (!confirmed) {
      return;
    }
    try {
      if (draftId) {
        await deleteEmailCampaign(draftId);
        toastManager.success('Draft deleted');
      }
    } catch (error) {
      handleError(error, 'Failed to delete the draft');
      return;
    }
    clearDraft();
    draft = emptyDraft();
    draftId = null;
    savedAt = null;
    savedSnapshot = '';
    resetGeneration++;
    loadedKey = keyOf(new URLSearchParams());
    await goto('/email/compose', { replaceState: true });
  };

  const previewRecipient = $derived(auth?.email ? { email: auth.email, name: auth.name ?? '' } : undefined);
</script>

<PageHeader
  title={draftId ? 'Edit draft' : 'Compose email'}
  description="Write in Markdown, preview exactly what recipients get, then send now, schedule it, or save a draft."
  back={draftId ? { href: '/email/campaigns?stage=draft', label: 'Drafts' } : undefined}
>
  {#snippet actions()}
    <Button
      variant="ghost"
      color={draftId ? 'danger' : 'secondary'}
      leadingIcon={draftId ? mdiDeleteOutline : mdiFileDocumentEditOutline}
      disabled={!ready}
      onclick={discard}>{draftId ? 'Delete draft' : 'Start over'}</Button
    >
    <Button
      variant="outline"
      leadingIcon={mdiContentSaveOutline}
      onclick={save}
      loading={saving}
      disabled={!ready || sending}
    >
      Save draft
    </Button>
    <Button variant="outline" leadingIcon={mdiTestTube} onclick={sendTest} disabled={!ready || !draft.markdown.trim()}>
      Send test
    </Button>
    <Button leadingIcon={mdiSend} onclick={send} disabled={!canSend} loading={sending}>
      Send{count ? ` to ${count}` : ''}…
    </Button>
  {/snippet}
</PageHeader>

{#if draftId}
  <div class="-mt-3 mb-4 flex items-center gap-2">
    <Badge size="small" color="secondary">Draft</Badge>
    <Text size="small" color="muted">
      {dirty ? 'Unsaved changes' : `Saved ${formatRelative(savedAt)}`}
    </Text>
  </div>
{/if}

{#if !ready}
  <div class="flex justify-center p-12"><LoadingSpinner /></div>
{:else}
  <div class="flex flex-col gap-6">
    <Card>
      <CardHeader><CardTitle>Kind of email</CardTitle></CardHeader>
      <CardBody>
        <CategoryPicker bind:value={draft.category} />
      </CardBody>
    </Card>

    <Card>
      <CardHeader><CardTitle>Recipients</CardTitle></CardHeader>
      <CardBody>
        {#key resetGeneration}
          <AudienceBuilder
            bind:audience={draft.audience}
            category={draft.category}
            bind:count
            bind:withoutInvite
            bind:resolving
          />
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
              <li>
                With the pending allowlist selected: <code>{'{{inviteCode}}'}</code> and
                <code>{'[Join the beta]({{inviteUrl}} "button")'}</code> give each person their own invite. Sending them marks
                those entries invited.
              </li>
              <li>Raw HTML is shown as text; only http(s) and mailto links are kept.</li>
            </ul>
          </Alert>
        {/if}

        <div class="grid gap-4 {layout === 'split' ? 'lg:grid-cols-2' : ''}">
          {#if layout !== 'preview'}
            <MarkdownEditor bind:value={draft.markdown} invites={draft.audience.allowlistPending} />
          {/if}
          {#if layout !== 'write'}
            <EmailPreview
              subject={draft.subject}
              markdown={draft.markdown}
              preview={draft.preview}
              category={draft.category}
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
      <Button variant="outline" leadingIcon={mdiContentSaveOutline} onclick={save} loading={saving} disabled={sending}>
        Save draft
      </Button>
      <Button variant="outline" leadingIcon={mdiTestTube} onclick={sendTest} disabled={!draft.markdown.trim()}>
        Send test
      </Button>
      <Button leadingIcon={mdiSend} onclick={send} disabled={!canSend} loading={sending}>
        Send{count ? ` to ${count}` : ''}…
      </Button>
    </div>
  </div>
{/if}
