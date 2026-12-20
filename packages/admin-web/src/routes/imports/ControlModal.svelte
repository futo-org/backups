<script lang="ts">
  import {
    controlImportJob,
    drainImportQueue,
    emergencyStopImports,
    clearImportStop,
    type ImportControlDto,
    type ImportQueueDto,
  } from '$lib/api/fetch-client';
  import { Field, FormModal, Input } from '@immich/ui';
  import { mdiCloudDownloadOutline, mdiAlertOctagonOutline } from '@mdi/js';
  import { handleError } from '$lib/utils/handle-error';
  type Action = ImportControlDto['action'] | 'drain' | 'open' | 'stop' | 'clear';
  const {
    action,
    job,
    stopId,
    onClose,
  }: {
    action: Action;
    stopId?: string | null;
    job?: ImportQueueDto['jobs'][number];
    onClose: (done?: boolean) => void;
  } = $props();
  const labels = {
    pause: 'Pause transfer',
    resume: 'Resume transfer',
    cancel: 'Cancel transfer',
    drain: 'Pause queue',
    open: 'Reopen queue',
    stop: 'Stop all imports',
    clear: 'Clear emergency stop',
  };
  const prompts = {
    pause: 'Stop granting work for this transfer. A staff member must resume it before the batch expires.',
    resume: 'Recheck the source and billing, then continue from verified data.',
    cancel: 'Delete the unfinished copy. This cannot be undone. The original backup stays intact.',
    drain:
      'Block new imports, source scans and transfer leases. Current requests can finish. Expiry and cleanup continue.',
    open: 'Accept new imports and resume queue processing. Deployment-level pauses still apply.',
    stop: 'Interrupt transfers, scans, verification and cleanup for every account. Agents check once a second. Storage may finish a write it already accepted. Verified data is kept.',
    clear: 'Allow cleanup to run again. Transfers and scans stay paused until you reopen the queue.',
  };
  let reason = $state('');
  async function onSubmit() {
    try {
      if (action === 'stop') {
        await emergencyStopImports({ reason: reason.trim() });
      } else if (action === 'clear') {
        if (!stopId) return;
        await clearImportStop(stopId, { reason: reason.trim() });
      } else if (action === 'drain' || action === 'open') {
        await drainImportQueue({ drain: action === 'drain', reason: reason.trim() });
      } else if (job) {
        await controlImportJob(job.id, { action, reason: reason.trim() });
      } else {
        return;
      }
      onClose(true);
    } catch (error) {
      handleError(error, 'Import status may have changed. Refresh and try again.');
    }
  }
</script>

<FormModal
  title={labels[action]}
  icon={action === 'stop' ? mdiAlertOctagonOutline : mdiCloudDownloadOutline}
  submitColor={action === 'stop' || action === 'cancel' ? 'danger' : 'primary'}
  submitText={labels[action]}
  disabled={!reason.trim()}
  {onClose}
  {onSubmit}
>
  <div class="flex flex-col gap-4">
    {#if job}<div class="break-all">
        <strong>{job.email}</strong>
        <p class="text-sm text-muted">{job.id}</p>
      </div>{/if}
    <p>{prompts[action]}</p>
    {#if action === 'stop'}
      <div class="flex flex-wrap gap-2">
        {#each ['Storage incident', 'Network incident', 'Unexpected traffic'] as cause}
          <button
            type="button"
            class="cursor-pointer rounded-lg border border-current/20 px-3 py-1.5 text-sm hover:bg-current/5"
            onclick={() => (reason = cause)}>{cause}</button
          >
        {/each}
      </div>
    {/if}
    <Field label="Reason" required description="Saved in the staff activity log. Omit credentials and customer data."
      ><Input bind:value={reason} maxlength={300} placeholder="Ticket or incident reference" /></Field
    >
  </div>
</FormModal>
