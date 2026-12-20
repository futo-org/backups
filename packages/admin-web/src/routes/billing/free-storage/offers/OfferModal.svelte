<script lang="ts">
  import {
    createStorageOffer,
    getStorageOfferClaims,
    updateStorageOffer,
    type StorageOfferCreateDto,
    type StorageOfferClaimsDto,
    type StorageOfferDto,
  } from '$lib/api/fetch-client';
  import StorageBillingOptions, { type BillingMode } from '$lib/billing/StorageBillingOptions.svelte';
  import StorageEmailOptions from '$lib/billing/StorageEmailOptions.svelte';
  import { handleError } from '$lib/utils/handle-error';
  import { isStorageUpgrade, type StorageGrantTemplate } from '@common/server';
  import { Button, Field, Modal, ModalBody, ModalFooter, HelperText, Input, Switch, Textarea } from '@immich/ui';
  import { HttpError } from '@oazapfts/runtime';
  import { onMount, untrack } from 'svelte';
  import { discordIds, offerChanges, upgradeSummary } from './offer';

  const { offer, onClose }: { offer?: StorageOfferDto; onClose: (result?: StorageOfferDto) => void } = $props();
  const initial = untrack(() => offer);
  let section = $state('terms');
  let saving = $state(false);
  let review = $state(false);
  let conflict = $state(false);
  let pending = $state(!!initial);
  let failed = $state(false);
  let claims = $state<StorageOfferClaimsDto['claims']>([]);
  let includeExisting = $state(false);
  let name = $state(initial?.name ?? '');
  let isCredit = $state(initial?.isCredit ?? false);
  let permanentCredits = $state(!initial?.creditExpiresAt);
  let creditUntil = $state(initial?.creditExpiresAt?.slice(0, 10) ?? '');
  let amount = $state(initial?.freeGigabytes.toString() ?? '');
  let billingMode = $state<BillingMode>(
    initial?.keepMinimum ? 'base' : initial?.requiresSubscription ? 'waived' : 'free',
  );
  let forever = $state(!initial?.endsAt);
  let until = $state(initial?.endsAt?.slice(0, 10) ?? '');
  let roles = $state(initial?.roleIds.join(', ') ?? '');
  let users = $state(initial?.discordUserIds.join(', ') ?? '');
  let template = $state<StorageGrantTemplate | 'none'>(initial ? (initial.emailTemplate ?? 'none') : 'thank_you');

  const roleIds = $derived(discordIds(roles, 'role'));
  const discordUserIds = $derived(discordIds(users, 'user'));
  const freeGigabytes = $derived(Number(amount));
  const invalidAmount = $derived(
    !/^\d+$/.test(amount) || freeGigabytes < 1 || !Number.isSafeInteger(freeGigabytes * 1_000_000_000),
  );
  const endsAt = $derived(
    forever || !until
      ? null
      : new Date(initial?.endsAt?.slice(0, 10) === until ? initial.endsAt : `${until}T00:00:00.000Z`),
  );
  const creditExpiresAt = $derived(
    isCredit && !permanentCredits && creditUntil ? new Date(creditUntil + 'T00:00:00Z') : null,
  );
  const invalidCreditDate = $derived(
    isCredit &&
      !permanentCredits &&
      (!creditExpiresAt || !(creditExpiresAt.getTime() > Date.now()) || (!!endsAt && creditExpiresAt < endsAt)),
  );
  const invalidDate = $derived(invalidCreditDate || (!forever && (!endsAt || !(endsAt.getTime() > Date.now()))));
  const invalid = $derived(
    !name.trim() ||
      invalidAmount ||
      invalidDate ||
      !roleIds ||
      !discordUserIds ||
      !(roleIds.length || discordUserIds.length),
  );

  const terms = $derived<StorageOfferCreateDto>({
    isCredit,
    creditExpiresAt: creditExpiresAt?.toISOString() ?? null,
    name: name.trim(),
    roleIds: roleIds ?? [],
    discordUserIds: discordUserIds ?? [],
    freeGigabytes,
    requiresSubscription: !isCredit && billingMode !== 'free',
    keepMinimum: !isCredit && billingMode === 'base',
    endsAt: endsAt?.toISOString() ?? null,
    emailTemplate: template === 'none' ? null : template,
  });
  const changes = $derived(offerChanges(initial, terms));
  const summary = $derived(upgradeSummary(claims, terms));
  const eligible = $derived(
    initial && !isCredit && !invalidAmount && !invalidDate && isStorageUpgrade(initial, terms) ? summary.eligible : 0,
  );
  const upgrades = $derived(includeExisting ? eligible : 0);
  const canReview = $derived(!invalid && !pending && !failed && changes.length > 0);
  const next = $derived(!initial && section === 'terms');
  const confirmText = $derived(
    !initial
      ? 'Create offer'
      : upgrades
        ? 'Save and upgrade ' + upgrades + ' ' + (upgrades === 1 ? 'grant' : 'grants')
        : 'Save changes',
  );

  const loadClaims = async () => {
    if (!initial) return;
    pending = true;
    failed = false;
    try {
      ({ claims } = await getStorageOfferClaims(initial.id));
    } catch (error) {
      failed = true;
      handleError(error, 'Could not check existing grants');
    } finally {
      pending = false;
    }
  };
  onMount(loadClaims);

  $effect(() => {
    if (!eligible) includeExisting = false;
  });

  const submit = async () => {
    if (saving) return;
    if (next) {
      section = 'audience';
      return;
    }
    if (!canReview) return;
    if (!review) {
      review = true;
      return;
    }
    saving = true;
    try {
      const saved = initial
        ? await updateStorageOffer(initial.id, {
            ...terms,
            expectedRevision: initial.revision,
            expectedClaimCount: claims.length,
            upgradeCount: upgrades,
          })
        : await createStorageOffer(terms);
      onClose(saved);
    } catch (error) {
      handleError(error, initial ? 'Failed to edit the offer' : 'Failed to create the offer');
      if (error instanceof HttpError && error.status === 409) {
        conflict = true;
      }
    } finally {
      saving = false;
    }
  };
</script>

<Modal
  title={review ? (initial ? 'Review changes' : 'Review offer') : initial ? 'Edit offer' : 'Create Discord offer'}
  size="large"
  icon={false}
  closeOnEsc={!saving}
  onClose={() => {
    if (!saving) onClose();
  }}
>
  <ModalBody>
    {#if review}
      <div class="space-y-4 py-1 text-sm">
        <h3 class="font-semibold wrap-anywhere">{initial?.name ?? terms.name}</h3>
        <div class="overflow-hidden rounded-xl border">
          <table
            class="w-full table-fixed text-left text-sm [overflow-wrap:anywhere] [&_td]:border-t [&_td]:p-3 [&_th]:p-3"
          >
            <thead class="bg-zinc-100 text-xs dark:bg-white/5"
              ><tr
                ><th class="w-1/4">Setting</th>{#if initial}<th>Current</th>{/if}<th>New</th></tr
              ></thead
            >
            <tbody>
              {#each changes as change (change.field)}
                <tr
                  ><td>{change.field}</td>{#if initial}<td class="opacity-75">{change.before}</td>{/if}<td
                    class="font-semibold">{change.after}</td
                  ></tr
                >
              {/each}
            </tbody>
          </table>
        </div>
        {#if conflict}
          <p role="alert" class="rounded-lg border border-amber-500 p-3">
            This offer or its claims changed. Close the editor and review the latest version before saving.
          </p>
        {:else if initial}
          <div
            class={[
              'rounded-lg border p-4',
              upgrades
                ? 'border-emerald-300 bg-emerald-50 text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950 dark:text-emerald-100'
                : 'bg-zinc-50 dark:bg-white/5',
            ]}
          >
            {#if upgrades}
              <strong>{upgrades} existing {upgrades === 1 ? 'grant' : 'grants'} will be upgraded</strong>
              <p>
                The upgrade starts today. Past charges stay the same. {summary.explanation}
              </p>
            {:else}
              <strong>New claims only</strong>
              <p>Existing grants keep their original terms.</p>
            {/if}
          </div>
          <p>
            Anyone confirming in Discord will see the latest terms and confirm again. Update older posts that mention
            previous terms.
          </p>
        {:else}
          <p>Creating an offer won’t post it to Discord. You can copy its ID after saving.</p>
        {/if}
      </div>
    {:else}
      <div class="mb-4 flex gap-6 border-b text-sm font-medium">
        {#each ['terms', 'audience'] as tab (tab)}
          <button
            class="cursor-pointer border-b-2 border-transparent pb-3 aria-pressed:border-primary aria-pressed:text-primary"
            aria-pressed={section === tab}
            onclick={() => (section = tab)}>{tab === 'terms' ? 'Offer terms' : 'Eligibility & email'}</button
          >
        {/each}
      </div>
      {#if section === 'terms'}
        <div class="space-y-4">
          <Field label="Offer name (staff only)" required
            ><Input bind:value={name} maxlength={100} placeholder="Community supporters" /></Field
          >
          {#if !initial}
            <fieldset>
              <legend class="mb-2 text-sm font-medium">Reward</legend>
              <div class="grid gap-2 sm:grid-cols-2">
                {#each [false, true] as credit (credit)}
                  <label
                    class="flex cursor-pointer items-start gap-3 rounded-lg border p-3 text-sm has-checked:border-primary has-checked:bg-primary/5"
                  >
                    <input class="mt-1" type="radio" name="reward" bind:group={isCredit} value={credit} />
                    <span
                      ><strong>{credit ? 'One-time credits' : 'Recurring allowance'}</strong>
                      <span class="mt-1 block text-xs opacity-75"
                        >{credit
                          ? 'A balance that decreases as storage is used.'
                          : 'A fixed amount of free storage each month.'}</span
                      ></span
                    >
                  </label>
                {/each}
              </div>
            </fieldset>
          {/if}
          <div class="grid gap-4 sm:grid-cols-2">
            <Field
              label={isCredit ? 'Credits per claim (GB-months)' : 'Storage per claim (GB)'}
              required
              invalid={!!amount && invalidAmount}
            >
              <Input bind:value={amount} inputmode="numeric" placeholder={isCredit ? '12000' : '250'} />
              {#if amount && invalidAmount}<HelperText color="danger"
                  >Enter a whole number from 1 to 9,007,199.</HelperText
                >{/if}
            </Field>
            <div class="space-y-2">
              <Field label={isCredit ? 'No claim deadline' : 'Never expires'}><Switch bind:checked={forever} /></Field>
              {#if !forever}
                <Field
                  label={isCredit ? 'Claims close at midnight UTC' : 'Expires at midnight UTC'}
                  required
                  invalid={!!until && invalidDate}
                >
                  <Input type="date" bind:value={until} />
                  {#if until && invalidDate}<HelperText color="danger">Choose a future date.</HelperText>{/if}
                </Field>
              {/if}
            </div>
          </div>
          {#if isCredit}
            <div class="space-y-3">
              <p class="text-sm">
                A month with billable storage uses at least 500 GB-months. A 12,000 GB-month balance covers a year at 1
                TB.
              </p>
              {#if !invalidAmount && freeGigabytes < 500}<p class="text-sm text-amber-700 dark:text-amber-300">
                  The recipient needs other credits or a subscription to cover the minimum.
                </p>{/if}
              <Field label="Unused credits never expire"><Switch bind:checked={permanentCredits} /></Field>
              {#if !permanentCredits}
                <Field label="Credits expire at midnight UTC" required invalid={!!creditUntil && invalidCreditDate}>
                  <Input type="date" bind:value={creditUntil} />
                  {#if invalidCreditDate}<HelperText color="danger"
                      >Choose a future date on or after the claim deadline.</HelperText
                    >{/if}
                </Field>
              {/if}
              {#if initial}<HelperText
                  >Changes apply to future claims. Credits already issued keep their amount and expiry.</HelperText
                >{/if}
            </div>
          {:else}
            <StorageBillingOptions bind:billingMode />
          {/if}
          {#if initial && !isCredit}
            {#if pending}<p role="status">Checking existing grants…</p>
            {:else if failed}<Button variant="outline" onclick={loadClaims}>Retry checking grants</Button>
            {:else if claims.length}
              <fieldset>
                <legend class="mb-2 text-sm font-medium">Apply changes to</legend>
                <div class="divide-y overflow-hidden rounded-lg border text-sm">
                  {#each [false, true] as upgrade (upgrade)}
                    <label
                      class="flex cursor-pointer items-start gap-3 px-3 py-2.5 has-checked:bg-primary-50 has-disabled:cursor-default"
                    >
                      <input
                        type="radio"
                        name="scope"
                        value={upgrade}
                        bind:group={includeExisting}
                        disabled={upgrade && !eligible}
                        class="mt-1 size-4 shrink-0 accent-primary"
                      />
                      <span>
                        <span class="font-medium"
                          >{!upgrade
                            ? 'New claims only'
                            : eligible
                              ? 'New claims and ' + eligible + ' existing ' + (eligible === 1 ? 'grant' : 'grants')
                              : 'Also upgrade existing grants'}</span
                        >
                        <span class="block text-slate-600 dark:text-slate-300">
                          {#if !upgrade}Keep {claims.length === 1
                              ? 'the previous claim'
                              : 'all ' + claims.length + ' previous claims'} unchanged.
                          {:else if eligible}Applies from today. {summary.explanation}
                          {:else}Only increases and extensions with the same subscription terms can apply to existing
                            grants.{/if}
                        </span>
                      </span>
                    </label>
                  {/each}
                </div>
              </fieldset>
            {:else}<p class="text-sm">No one has claimed this offer yet.</p>{/if}
          {/if}
        </div>
      {:else}
        <div class="space-y-4">
          <div>
            <h3 class="font-semibold">Who can claim</h3>
            <p class="text-sm">
              Add at least one role or person. Anyone with a listed role or user ID can claim once. Changing eligibility
              leaves past claims in place.
            </p>
          </div>
          <Field label="Discord role IDs" invalid={!roleIds}>
            <Textarea bind:value={roles} rows={2} placeholder="Paste role IDs, separated by commas" />
            {#if !roleIds}<HelperText color="danger">Enter up to 250 Discord role IDs.</HelperText>{/if}
          </Field>
          <Field label="Discord user IDs" invalid={!discordUserIds}>
            <Textarea bind:value={users} rows={2} placeholder="Paste individual user IDs" />
            {#if !discordUserIds}<HelperText color="danger">Enter up to 1,000 Discord user IDs.</HelperText>{/if}
          </Field>
          <StorageEmailOptions bind:template />
          <p class="text-sm">This choice applies to new claims. Existing recipients won’t get another claim email.</p>
          {#if !name.trim() || invalidAmount || invalidDate}<HelperText color="danger"
              >Finish the offer terms before reviewing.</HelperText
            >{/if}
        </div>
      {/if}
    {/if}
  </ModalBody>
  <ModalFooter>
    <div class="flex w-full flex-wrap items-center justify-end gap-2">
      {#if conflict}
        <Button onclick={() => onClose()}>Close and refresh</Button>
      {:else}
        <Button
          variant="outline"
          disabled={saving}
          onclick={() => {
            if (review) review = false;
            else onClose();
          }}>{review ? 'Back' : 'Cancel'}</Button
        >
        <Button
          loading={saving}
          disabled={next ? !name.trim() || invalidAmount || invalidDate : !canReview}
          onclick={submit}
        >
          {review ? confirmText : next ? 'Next' : initial ? 'Review changes' : 'Review offer'}
        </Button>
      {/if}
    </div>
  </ModalFooter>
</Modal>
