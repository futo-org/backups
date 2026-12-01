<script lang="ts">
  import { applyAction, insertText, shortcutAction, type EditorAction, type EditorState } from '$lib/email/editor';
  import { IconButton, Select } from '@immich/ui';
  import {
    mdiCodeBraces,
    mdiCodeTags,
    mdiFormatBold,
    mdiFormatHeader2,
    mdiFormatHeader3,
    mdiFormatItalic,
    mdiFormatListBulleted,
    mdiFormatListNumbered,
    mdiFormatQuoteClose,
    mdiFormatStrikethrough,
    mdiGestureTapButton,
    mdiImageOutline,
    mdiLinkVariant,
    mdiMinus,
  } from '@mdi/js';
  import { tick } from 'svelte';

  type Props = { value: string; rows?: number; invites?: boolean };

  let { value = $bindable(), rows = 22, invites = false }: Props = $props();

  let textarea = $state<HTMLTextAreaElement | null>(null);

  const tools: Array<{ action: EditorAction; icon: string; label: string } | 'divider'> = [
    { action: 'bold', icon: mdiFormatBold, label: 'Bold (Ctrl+B)' },
    { action: 'italic', icon: mdiFormatItalic, label: 'Italic (Ctrl+I)' },
    { action: 'strike', icon: mdiFormatStrikethrough, label: 'Strikethrough (Ctrl+Shift+X)' },
    { action: 'code', icon: mdiCodeTags, label: 'Inline code (Ctrl+E)' },
    'divider',
    { action: 'heading2', icon: mdiFormatHeader2, label: 'Heading' },
    { action: 'heading3', icon: mdiFormatHeader3, label: 'Subheading' },
    { action: 'quote', icon: mdiFormatQuoteClose, label: 'Quote' },
    { action: 'bullets', icon: mdiFormatListBulleted, label: 'Bulleted list' },
    { action: 'numbers', icon: mdiFormatListNumbered, label: 'Numbered list' },
    'divider',
    { action: 'link', icon: mdiLinkVariant, label: 'Link (Ctrl+K)' },
    { action: 'button', icon: mdiGestureTapButton, label: 'Button link' },
    { action: 'image', icon: mdiImageOutline, label: 'Image' },
    { action: 'codeBlock', icon: mdiCodeBraces, label: 'Code block' },
    { action: 'rule', icon: mdiMinus, label: 'Divider' },
  ];

  const INVITE_BUTTON = '\n\n[Join the beta]({{inviteUrl}} "button")\n\n';

  const variables = $derived([
    { value: '{{name|there}}', label: 'Name (fallback “there”)' },
    { value: '{{name}}', label: 'Name' },
    { value: '{{email}}', label: 'Email' },
    ...(invites
      ? [
          { value: '{{inviteCode}}', label: 'Invite code' },
          { value: INVITE_BUTTON, label: 'Invite button' },
        ]
      : []),
  ]);

  const current = (): EditorState => ({
    value,
    start: textarea?.selectionStart ?? value.length,
    end: textarea?.selectionEnd ?? value.length,
  });

  const commit = async (next: EditorState) => {
    value = next.value;
    await tick();
    textarea?.focus();
    textarea?.setSelectionRange(next.start, next.end);
  };

  const run = (action: EditorAction) => commit(applyAction(current(), action));

  const onkeydown = (event: KeyboardEvent) => {
    const action = shortcutAction(event);
    if (action) {
      event.preventDefault();
      void run(action);
    }
  };

  let variable = $state<string>();

  const insertVariable = (selected: string) => {
    void commit(insertText(current(), selected));
    variable = undefined;
  };
</script>

<div
  class="flex flex-col overflow-hidden rounded-xl border border-gray-300 focus-within:border-primary dark:border-gray-700"
>
  <div
    class="flex flex-wrap items-center gap-0.5 border-b border-gray-300 bg-subtle p-1 dark:border-gray-700"
    role="toolbar"
    aria-label="Formatting"
  >
    {#each tools as tool, index (index)}
      {#if tool === 'divider'}
        <span class="mx-1 h-5 w-px bg-gray-300 dark:bg-gray-700" aria-hidden="true"></span>
      {:else}
        <IconButton
          icon={tool.icon}
          aria-label={tool.label}
          title={tool.label}
          variant="ghost"
          color="secondary"
          size="small"
          onclick={() => run(tool.action)}
        />
      {/if}
    {/each}
    <div class="ml-auto w-52">
      <Select
        size="small"
        placeholder={invites ? 'Insert variable or invite' : 'Insert variable'}
        options={variables}
        bind:value={variable}
        onChange={insertVariable}
      />
    </div>
  </div>
  <textarea
    bind:this={textarea}
    bind:value
    {onkeydown}
    {rows}
    spellcheck="true"
    aria-label="Email body (Markdown)"
    class="w-full resize-y bg-transparent p-4 font-mono text-sm leading-6 outline-none"></textarea>
</div>
