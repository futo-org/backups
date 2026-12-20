<script lang="ts">
  import { onMount, untrack } from "svelte";
  import { t } from "svelte-i18n-lingui";
  import { Button, Icon } from "@immich/ui";
  import {
    mdiArrowRight,
    mdiCheck,
    mdiCloudOutline,
    mdiBucketOutline,
    mdiLockOutline,
    mdiFolderOutline,
    mdiContentCopy,
    mdiRefresh,
  } from "@mdi/js";
  import {
    cancelImportJob,
    createResticUrl,
    listImports,
    quoteImport,
    reconnectImport,
    resumeImport,
    scanImportSource,
    startImport,
    type ImportsDto,
    type ImportPriceDto,
    type ScanSourceDto,
  } from "@futo-org/backups-api-client";
  import { formatBytes } from "$lib/utils/format";
  import type { PageProps } from "./$types";

  let { data }: PageProps = $props();
  type Scan = ImportsDto["scans"][number];
  let scans = $state<Scan[]>(untrack(() => data.initial.scans));
  let limitTB = $state(untrack(() => data.initial.limitTB));
  let draining = $state(untrack(() => data.initial.draining));
  let current = $state(untrack(() => scans[0]?.id ?? ""));
  let active = $derived(scans.find((s) => s.id === current));
  let selected = $state<string[]>([]);
  let items = $derived(
    active?.items.filter((c) => selected.includes(c.id)) ?? [],
  );
  let bytes = $derived(items.reduce((n, c) => n + c.bytes, 0));
  let overLimit = $derived(bytes > limitTB * 1e12);
  const supportUrl = "https://discord.immich.app";
  let quote = $state<ImportPriceDto>();
  let paused = $state(false);
  let quoteExpired = $state(false);
  let disconnected = $state(false);
  let polling = false;
  function expireQuote() {
    quoteExpired = true;
    paused = false;
  }
  $effect(() => {
    if (!quote) return;
    const timer = setTimeout(
      expireQuote,
      Math.max(0, quote.expires - Date.now()),
    );
    return () => clearTimeout(timer);
  });
  let busy = $state(false);
  let message = $state("");
  let copied = $state("");
  let cancelId = $state("");
  let provider = $state<ScanSourceDto["provider"]>("b2");
  let region = $state(""),
    bucket = $state(""),
    prefix = $state("");
  let access = $state(""),
    secret = $state(""),
    token = $state("");
  let step = $derived(
    !active ? 0 : active.state === "submitted" ? 3 : quote ? 2 : 1,
  );
  const states = $derived<Record<string, string>>({
    pending: $t`Waiting to scan`,
    scanning: $t`Scanning bucket…`,
    error: $t`Scan failed`,
    complete: $t`Scan complete`,
    submitted: $t`Transfers`,
    queued: $t`Queued`,
    preparing: $t`Checking source`,
    copying: $t`Copying`,
    paused: $t`Paused by support`,
    verifying: $t`Verifying`,
    ready: $t`Copied`,
    failed: $t`Failed`,
    cleanup: $t`Removing partial copy`,
    cancelled: $t`Cancelled`,
    billing: $t`Billing required`,
    access: $t`Update access`,
  });
  const reasons = $derived<Record<string, string>>({
    locked: $t`Lock found. Pause writers and scan again.`,
    access: $t`Check the region and read-only key for this bucket.`,
    archive: $t`Restore archived objects with your provider first.`,
    invalid: $t`Incomplete or unsupported restic layout.`,
    changed: $t`The source changed. Pause writers and scan again.`,
    limit: $t`The repository contains an unsupported number or size of key files.`,
    expired: $t`Access expired. Scan again.`,
    billing: $t`Check the payment method on your account.`,
    unavailable: $t`The storage service did not respond. Please try again later.`,
    placement: $t`The destination changed. Start a new scan.`,
  });
  function clearKeys() {
    access = "";
    secret = "";
    token = "";
  }
  function open(id: string) {
    current = id;
    selected = [];
    quote = undefined;
    paused = false;
    cancelId = "";
    message = "";
    copied = "";
    clearKeys();
    const saved = sessionStorage.getItem("import:" + id);
    if (saved) selected = saved.split(",").filter(Boolean);
  }
  function reset(scan?: Scan) {
    open("");
    provider = scan?.provider === "aws" ? "aws" : "b2";
    bucket = scan?.bucket ?? "";
    prefix = scan?.prefix ?? "";
    region = scan?.region ?? "";
  }
  let version = 0;
  async function refresh() {
    const v = ++version;
    const result = await listImports();
    if (v !== version) return;
    disconnected = false;
    limitTB = result.limitTB;
    draining = result.draining;
    scans = result.scans;
    if (overLimit) quote = undefined;
    if (current && !scans.some((s) => s.id === current)) {
      reset();
      message = $t`The scan expired. Connect the bucket again.`;
    }
  }
  async function run(fn: () => Promise<void>) {
    if (busy) return;
    busy = true;
    message = "";
    try {
      await fn();
    } catch (e) {
      const details = (e as { data?: { message?: unknown } })?.data?.message;
      message =
        typeof details === "string"
          ? details
          : $t`Could not complete this request. Please try again.`;
    } finally {
      busy = false;
    }
  }
  onMount(() => {
    open(current);
    const timer = setInterval(() => {
      if (
        !busy &&
        !polling &&
        (disconnected ||
          draining ||
          overLimit ||
          scans.some(
            (s) =>
              ["scanning", "pending"].includes(s.state) ||
              s.jobs.some(
                (j) => !["ready", "cancelled", "failed"].includes(j.state),
              ),
          ))
      ) {
        polling = true;
        const request = refresh();
        const pendingVersion = version;
        void request
          .catch(() => {
            if (pendingVersion === version) disconnected = true;
          })
          .finally(() => {
            polling = false;
          });
      }
    }, 5000);
    return () => clearInterval(timer);
  });
  async function connect() {
    const keys = { access, secret, token: token || undefined };
    clearKeys();
    if (active) {
      await reconnectImport(active.id, keys);
      await refresh();
    } else {
      const result = await scanImportSource({
        provider,
        region: region.trim(),
        bucket: bucket.trim(),
        prefix,
        ...keys,
      });
      await refresh();
      open(result.id);
    }
  }
  async function review() {
    if (!active) return;
    paused = false;
    sessionStorage.setItem("import:" + active.id, selected.join(","));
    quote = await quoteImport(active.id, { selection: selected });
    quoteExpired = quote.expires <= Date.now();
  }
  async function start() {
    if (!active || draining || overLimit || !paused || !quote?.billingReady)
      return;
    if (quoteExpired || quote.expires <= Date.now()) {
      expireQuote();
      return;
    }
    await startImport(active.id, { quoteId: quote.id, paused: true });
    sessionStorage.removeItem("import:" + active.id);
    quote = undefined;
    await refresh();
  }
  async function copy(id: string) {
    const { url } = await createResticUrl(id);
    await navigator.clipboard.writeText(url);
    copied = id;
  }
  const title = $derived(
    [
      $t`Import backups`,
      $t`Select repositories`,
      $t`Review import`,
      $t`Import status`,
    ][step],
  );
</script>

<svelte:head><title>{title} · FUTO Backups</title></svelte:head>
{#snippet keys(aws: boolean)}
  <div class="pair">
    <label
      >{aws ? $t`Access key ID` : $t`Key ID`}<input
        required
        autocomplete="off"
        bind:value={access}
      /></label
    >
    <label
      >{aws ? $t`Secret access key` : $t`Application key`}<input
        required
        type="password"
        autocomplete="new-password"
        bind:value={secret}
      /></label
    >
  </div>
  {#if aws}<label
      >{$t`Session token (optional)`}<input
        type="password"
        autocomplete="new-password"
        bind:value={token}
      /></label
    >{/if}
{/snippet}
<div class="imports">
  <div class="crumb">
    <a href="/dashboard/backups">{$t`Backups`}</a> / {$t`Import backups`}
  </div>
  <div class="row">
    <h1>{title}</h1>
    {#if active}<Button
        variant="outline"
        disabled={busy}
        onclick={() => reset()}>{$t`New scan`}</Button
      >{/if}
  </div>
  <p>
    {$t`Keep your encrypted snapshots and use your original restic password on your device.`}
  </p>
  <ol>
    {#each [$t`Connect`, $t`Select`, $t`Review`, $t`Transfer`] as label, i}
      <li
        class:active={step === i}
        aria-current={step === i ? "step" : undefined}
      >
        <b
          >{#if step > i}<Icon icon={mdiCheck} size="18" />{:else}{i +
              1}{/if}</b
        ><span>{label}</span>
      </li>
    {/each}
  </ol>
  {#if draining}<p role="status">
      {$t`Imports are temporarily paused. You can still view or cancel unfinished transfers.`}
    </p>{/if}
  {#if disconnected}<div role="alert">
      {$t`Connection lost. Retrying…`}
    </div>{/if}
  {#if message}<div role="alert">{message}</div>{/if}
  <div class="layout">
    {#if !active}
      <form
        class="card"
        onsubmit={(event) => {
          event.preventDefault();
          void run(connect);
        }}
      >
        <h2>{$t`Connect a bucket`}</h2>
        <p>
          {$t`Create a temporary key limited to listing and reading the backups you want to copy.`}
        </p>
        <p>
          {$t`Pause backups, pruning and all other changes to these folders before scanning. Keep them paused until the import finishes.`}
        </p>
        <div class="pair providers">
          {#each ["b2", "aws"] as option}
            <button
              type="button"
              aria-pressed={provider === option}
              onclick={() => {
                provider = option === "aws" ? "aws" : "b2";
                region = "";
                clearKeys();
              }}
              ><Icon
                icon={option === "b2" ? mdiCloudOutline : mdiBucketOutline}
              />{option === "b2" ? "Backblaze B2" : "Amazon S3"}</button
            >
          {/each}
        </div>
        <div class="pair">
          <label
            >{$t`Bucket name`}<input
              required
              autocomplete="off"
              bind:value={bucket}
              placeholder="my-backups"
            /></label
          >
          <label
            >{$t`Region`}<input
              required
              autocomplete="off"
              bind:value={region}
              placeholder={provider === "aws" ? "us-east-1" : "eu-central-003"}
            /></label
          >
        </div>
        {@render keys(provider === "aws")}
        <label
          >{$t`Folder prefix (optional)`}<input
            bind:value={prefix}
            placeholder="restic/"
          /></label
        >
        <small
          >{$t`Leave blank to search the whole bucket. Scanning may incur request fees.`}</small
        >
        <footer>
          <Button
            type="submit"
            disabled={busy || draining}
            trailingIcon={mdiArrowRight}>{$t`Find repositories`}</Button
          >
        </footer>
      </form>
      <aside>
        <svg
          class="illustration"
          viewBox="0 0 260 118"
          fill="none"
          aria-hidden="true"
          ><g fill="#dee4fc"
            ><ellipse cx="46" cy="94" rx="37" ry="10" /><ellipse
              cx="210"
              cy="94"
              rx="43"
              ry="11"
            /></g
          ><g
            fill="#fff"
            stroke="#4658b7"
            stroke-width="2"
            stroke-linejoin="round"
            ><path d="M14 36L23 84Q46 99 69 84L78 36Z" fill="#bdc9f9" /><path
              d="M14 36L23 84Q36 92 49 91L49 42Z"
              stroke="none"
              fill="#e6ebff"
            /><ellipse cx="46" cy="36" rx="32" ry="11" /><ellipse
              cx="46"
              cy="37"
              rx="23"
              ry="6"
              fill="#afbcf6"
              stroke="none"
            /><path d="M19 58Q46 77 73 58" fill="none" /><path
              d="M173 38L210 18L247 38V79L210 99L173 79Z"
              fill="#7486da"
            /><path d="M173 38L210 58V99L173 79Z" fill="#c1cdfd" /><path
              d="M173 38L210 18L247 38L210 58Z"
              fill="#f8faff"
            /><path d="M191 28L228 48V62" fill="none" /><path
              d="M183 66L196 73M183 72L191 77"
              stroke-linecap="round"
            /><path
              d="M85 53C99 20 140 20 158 53"
              fill="none"
              stroke-dasharray="4 6"
              stroke-linecap="round"
            /><path d="M149 52L159 55L161 44" fill="none" /><circle
              cx="122"
              cy="32"
              r="10"
              fill="#4354b6"
            /><path
              stroke="white"
              d="M117 32H127M123 28L127 32L123 36"
              fill="none"
            /><path
              d="M235 12V22M230 17H240M12 9V17M8 13H16M103 77V85M99 81H107"
              stroke="#91a0e3"
              stroke-linecap="round"
            /></g
          ></svg
        >
        <h3>{$t`Read-only access`}</h3>
        <p>
          {$t`We never change your source. We encrypt the key and remove it when the import ends or the scan expires.`}
        </p>
        <hr />
        <h3>{$t`Before you begin`}</h3>
        <p>
          {$t`You can copy up to ${limitTB} TB in one import.`}
          <a href={supportUrl} target="_blank" rel="noopener noreferrer"
            >{$t`Request a higher limit in #backups-support`} ↗</a
          >
        </p>
        <p>
          {$t`Check that you can open your original repository. You’ll need a verified payment method to start copying.`}
        </p>
      </aside>
    {:else if step === 1}
      {@const scan = active}
      <section class="card">
        <h2>{scan.bucket}</h2>
        <p>
          {scan.provider === "b2" ? "Backblaze B2" : "Amazon S3"} · {scan.prefix ||
            "/"}
        </p>
        <p role="status" class="notice">
          {states[scan.state]}
          {scan.reason ? reasons[scan.reason] : ""}
        </p>
        {#if scan.partial}<p>
            {$t`Search limit reached. Scan a narrower folder to find more repositories.`}
          </p>{/if}
        {#if scan.state === "complete" && !scan.items.length}<h3>
            {$t`No restic repositories found`}
          </h3>
          <p>
            {$t`Check the prefix and permissions. Choose the folder that contains config, keys, index, snapshots and data.`}
          </p>{/if}
        {#each scan.items as c (c.id)}
          <label class="entry" class:chosen={selected.includes(c.id)}
            ><input
              type="checkbox"
              bind:group={selected}
              value={c.id}
              disabled={!!c.reason || busy}
            /><Icon icon={c.reason ? mdiLockOutline : mdiFolderOutline} />
            <span class="grow"
              >{c.prefix || "/"}<small
                >{c.reason
                  ? reasons[c.reason]
                  : $t`${c.snapshots} snapshot files`}</small
              ></span
            >{#if !c.reason}<strong>{formatBytes(c.bytes)}</strong>{/if}</label
          >
        {/each}
        {#if !["pending", "scanning"].includes(scan.state)}<footer>
            <Button
              variant="outline"
              onclick={() => reset(scan)}
              disabled={busy}>{$t`Change source or rescan`}</Button
            >
          </footer>{/if}
      </section>
      <aside>
        <h3>{$t`Selected for import`}</h3>
        <div class="amount">{formatBytes(bytes)}</div>
        <p>{$t`${items.length} repositories selected`}</p>
        <hr />
        {#if overLimit}
          <h3 role="status">{$t`Over your ${limitTB} TB limit`}</h3>
          <p>
            {$t`Select fewer repositories or ask for a higher limit in a private ticket. In #backups-support, choose Get support and request at least ${Math.ceil(bytes / 1e12)} TB.`}
          </p>
          <a href={supportUrl} target="_blank" rel="noopener noreferrer"
            >{$t`Request a higher limit`} ↗</a
          >
          <small
            >{$t`Share the size only. Never send your keys or password.`}</small
          >
          <div class="mb-3">
            <Button
              variant="outline"
              disabled={busy}
              onclick={() => run(refresh)}
              leadingIcon={mdiRefresh}>{$t`Check limit`}</Button
            >
          </div>
        {:else}
          <p>
            {$t`We checked the restic layout. Only you can confirm that the backups open and restore correctly.`}
          </p>
        {/if}
        <Button
          onclick={() => run(review)}
          disabled={busy || draining || !items.length || overLimit}
          trailingIcon={mdiArrowRight}>{$t`Review import`}</Button
        >
        {#if !overLimit}<small
            >{$t`Your limit is ${limitTB} TB per import.`}</small
          >{/if}
      </aside>
    {:else if quote && step === 2}
      <section class="card">
        <div class="row">
          <h2>{$t`Import summary`}</h2>
          <button
            class="link"
            disabled={busy}
            onclick={() => {
              quote = undefined;
              paused = false;
            }}>{$t`Edit selection`}</button
          >
        </div>
        <p>{active.bucket} → {quote.site}</p>
        {#each items as item}<div class="entry">
            <Icon icon={mdiFolderOutline} /><span class="grow"
              >{item.prefix || "/"}</span
            >{formatBytes(item.bytes)}
          </div>{/each}
        <h3>{$t`Billing`}</h3>
        {#if quote.billingReady}<p class="success">
            {$t`Payment method verified`}
          </p>
        {:else}<p>
            {$t`Set up billing in a new tab, then return here to check your payment method.`}
          </p>
          <div class="row">
            <a href="/dashboard/billing" target="_blank" rel="noopener"
              >{$t`Set up billing`} ↗</a
            ><Button
              variant="outline"
              leadingIcon={mdiRefresh}
              disabled={busy}
              onclick={() => run(review)}>{$t`Check billing`}</Button
            >
          </div>{/if}
        <hr />
        {#if quoteExpired}
          <p role="status">
            {$t`This estimate has expired. Refresh it and confirm your backups are still paused.`}
          </p>
        {/if}
        <label class="confirm"
          ><input
            type="checkbox"
            disabled={quoteExpired || busy}
            bind:checked={paused}
          />{$t`I’ve paused backups, pruning and other changes to these folders until the import finishes.`}</label
        >
        <footer>
          <Button variant="outline" disabled={busy} onclick={() => run(review)}
            >{$t`Refresh estimate`}</Button
          ><Button
            disabled={busy ||
              draining ||
              overLimit ||
              !paused ||
              quoteExpired ||
              !quote.billingReady}
            onclick={() => run(start)}
            trailingIcon={mdiArrowRight}>{$t`Start import`}</Button
          >
        </footer>
      </section>
      <aside class="price">
        <h3>{$t`Estimated storage cost`}</h3>
        <div class="amount">
          {new Intl.NumberFormat(undefined, {
            style: "currency",
            currency: quote.currency,
          }).format(quote.amount / 100)}
        </div>
        <p>
          {$t`Additional cost for a full month. Storage is metered when each copy is ready.`}
        </p>
        <hr />
        <h3>{$t`Source provider fees`}</h3>
        <p>
          {$t`Your provider may charge for requests and downloading ${formatBytes(bytes)}. Retries can increase these charges.`}
        </p>
      </aside>
    {:else}
      {@const scan = active}
      <section class="card">
        <h2>{scan.bucket}</h2>
        <p>
          {$t`You can close this page and return to Backups to check progress.`}
        </p>
        {#each scan.jobs as job (job.id)}
          {@const total =
            scan.items.find((c) => c.id === job.candidateId)?.bytes ?? 0}
          <div class="transfer">
            <div class="row">
              <h3>{job.name}</h3>
              <strong class:success={job.state === "ready"}
                >{states[job.state]}</strong
              >
            </div>
            <progress aria-label={job.name} value={job.transferred} max={total}
            ></progress>
            <div class="row">
              <small
                >{formatBytes(job.transferred)} / {formatBytes(total)}</small
              >
              {#if job.state === "ready"}<Button
                  variant="outline"
                  size="small"
                  leadingIcon={mdiContentCopy}
                  onclick={() => run(() => copy(job.id))}
                  disabled={busy}
                  >{copied === job.id
                    ? $t`URL copied`
                    : $t`Copy restic URL`}</Button
                >
              {:else if !["cleanup", "cancelled", "failed"].includes(job.state)}
                <button
                  class="link"
                  disabled={busy}
                  onclick={() => (cancelId = job.id)}>{$t`Cancel`}</button
                >
              {/if}
            </div>
            {#if cancelId === job.id}<p>
                {$t`Remove this unfinished copy? Your source stays unchanged.`}
              </p>
              <div class="row">
                <button class="link" onclick={() => (cancelId = "")}
                  >{$t`Keep importing`}</button
                ><Button
                  color="danger"
                  disabled={busy}
                  onclick={() =>
                    run(async () => {
                      await cancelImportJob(job.id);
                      cancelId = "";
                      await refresh();
                    })}>{$t`Cancel transfer`}</Button
                >
              </div>{/if}
            {#if job.reason && reasons[job.reason]}<p>
                {reasons[job.reason]}
              </p>{/if}
          </div>
        {/each}
        {#if scan.jobs.some((j) => j.state === "access")}
          <form
            onsubmit={(event) => {
              event.preventDefault();
              void run(connect);
            }}
          >
            <h3>{$t`Update read-only access`}</h3>
            {@render keys(scan.provider === "aws")}<Button
              type="submit"
              disabled={busy || draining}>{$t`Recheck and resume`}</Button
            >
          </form>
        {:else if scan.jobs.some((j) => j.state === "billing")}<div class="row">
            <a href="/dashboard/billing" target="_blank" rel="noopener"
              >{$t`Update billing`} ↗</a
            ><Button
              disabled={busy || draining}
              onclick={() =>
                run(async () => {
                  await resumeImport(scan.id);
                  await refresh();
                })}>{$t`Resume`}</Button
            >
          </div>{/if}
      </section>
      <aside>
        <h3>{$t`Before you switch`}</h3>
        <p>
          {$t`Keep the source paused until copying finishes. All original unlock keys are preserved.`}
        </p>
        <hr />
        <p>
          {$t`Keep the restic URL private. Use your original password locally, compare snapshot IDs and restore an older file before switching your backup job.`}
        </p>
        <p>{$t`Revoke your temporary provider key once all copies finish.`}</p>
      </aside>
    {/if}
  </div>
  {#if scans.length}<section class="recent">
      <h2>{$t`Recent imports`}</h2>
      {#each scans as scan (scan.id)}<button
          class="row"
          aria-current={scan.id === current ? "true" : undefined}
          disabled={busy || scan.id === current}
          onclick={() => open(scan.id)}
          ><span
            >{scan.bucket} / {scan.prefix}
            <small>{scan.region} · {scan.id.slice(0, 8)}</small></span
          ><span>{states[scan.state]} →</span></button
        >{/each}
    </section>{/if}
</div>

<style>
  .imports {
    --accent: var(--immich-ui-primary-500);
    --line: color-mix(in srgb, currentColor 15%, transparent);
    --tint: color-mix(in srgb, var(--accent) 7%, transparent);
    max-width: 1020px;
    margin: 1.25rem auto 4rem;
    padding-inline: 1rem;
    font-size: 0.95rem;
    line-height: 1.55;
    overflow-wrap: anywhere;
  }
  h1,
  h2,
  h3,
  .amount {
    font-weight: 650;
    letter-spacing: -0.025em;
    line-height: 1.25;
  }
  h1 {
    font-size: 2rem;
    margin: 0.7rem 0;
  }
  h2 {
    font-size: 1.35rem;
  }
  h3 {
    font-size: 1.04rem;
  }
  p,
  small,
  .crumb {
    color: color-mix(in srgb, currentColor 78%, transparent);
    font-weight: 400;
  }
  p,
  small {
    margin: 0.45rem 0 0.85rem;
    display: block;
  }
  small {
    font-size: 0.83rem;
  }
  a,
  .link {
    color: var(--accent);
    font-weight: 600;
  }
  button,
  a {
    cursor: pointer;
  }
  button:disabled {
    cursor: default;
  }
  a:hover,
  .link:hover {
    text-decoration: underline;
  }
  .row,
  footer,
  .entry,
  li,
  ol,
  .confirm,
  .providers button {
    display: flex;
    align-items: center;
    gap: 0.8rem;
  }
  .row,
  footer {
    justify-content: space-between;
    flex-wrap: wrap;
  }
  .crumb,
  .entry,
  label,
  ol,
  .link {
    font-size: 0.9rem;
  }
  ol {
    margin: 1.75rem 0;
    max-width: 690px;
  }
  li {
    flex: 1;
    font-weight: 550;
    gap: 0.5rem;
  }
  .illustration {
    width: 100%;
    max-width: 238px;
    display: block;
    margin: 0 auto 1rem;
  }
  li {
    white-space: nowrap;
    min-width: max-content;
  }
  li b {
    flex-shrink: 0;
  }

  li + li:before {
    content: "";
    height: 1px;
    background: var(--line);
    flex: 1;
  }
  li:first-child {
    flex: 0 0 auto;
  }
  li:last-child {
    flex: 1;
  }
  li b {
    display: grid;
    place-items: center;
    width: 30px;
    height: 30px;
    border-radius: 50%;
    background: var(--tint);
    color: var(--accent);
  }
  li.active {
    color: var(--accent);
  }
  li.active b {
    background: var(--accent);
    color: var(--color-white);
  }
  .layout {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(240px, 30%);
    gap: 1.5rem;
    align-items: start;
  }
  .card,
  aside {
    border-radius: 1.1rem;
    padding: 1.55rem;
    min-width: 0;
  }
  .card {
    border: 1px solid var(--line);
  }
  aside,
  .notice,
  .chosen {
    background: var(--tint);
  }
  aside h3 {
    margin: 0.65rem 0;
  }
  aside p {
    font-size: 0.91rem;
  }
  hr,
  footer,
  .entry,
  .transfer,
  .recent button {
    border-top: 1px solid var(--line);
  }
  hr {
    margin: 1.3rem 0;
  }
  footer {
    margin-top: 1.5rem;
    padding-top: 1.15rem;
  }
  footer:has(> :global(:only-child)) {
    justify-content: flex-end;
  }
  label {
    font-weight: 550;
    display: block;
  }
  input:not([type="checkbox"]),
  .providers button {
    border: 1px solid var(--line);
    border-radius: 0.7rem;
    padding: 0.7rem;
    width: 100%;
    background: transparent;
    font-weight: 400;
    margin-top: 0.3rem;
  }
  input[type="checkbox"] {
    width: 1.1rem;
    height: 1.1rem;
    flex-shrink: 0;
    accent-color: var(--accent);
  }
  .pair {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 1rem;
    margin: 1rem 0;
  }
  .providers button {
    justify-content: center;
    font-weight: 600;
  }
  .providers button[aria-pressed="true"] {
    color: var(--accent);
    background: var(--tint);
    box-shadow: inset 0 0 0 1px var(--accent);
    border-color: var(--accent);
  }
  .entry,
  .transfer {
    padding: 1.15rem 0;
  }
  .entry {
    padding-inline: 0.6rem;
  }
  .entry small,
  .transfer small,
  .recent small {
    margin: 0;
  }
  .entry:last-of-type {
    margin-bottom: 1rem;
  }
  .grow {
    flex: 1;
    min-width: 0;
  }
  .amount {
    font-size: 1.85rem;
    margin-top: 1rem;
  }
  .confirm {
    align-items: flex-start;
    font-weight: 450;
  }
  .confirm input {
    margin-top: 0.16rem;
  }
  progress {
    accent-color: var(--accent);
    width: 100%;
    margin: 0.7rem 0;
    height: 0.7rem;
  }
  .transfer strong,
  .success {
    font-size: 0.86rem;
    color: var(--accent);
  }
  .success {
    color: var(--immich-ui-success-600);
  }
  .notice,
  [role="alert"] {
    padding: 0.85rem 1rem;
    border-radius: 0.8rem;
    margin-bottom: 1rem;
  }
  [role="alert"] {
    background: color-mix(in srgb, #da8723 15%, transparent);
  }
  .recent {
    margin-top: 2rem;
  }
  .recent h2 {
    font-size: 1.08rem;
    margin-bottom: 0.8rem;
  }
  .recent button {
    width: 100%;
    text-align: left;
    padding: 0.85rem 0.4rem;
  }
  .recent button[aria-current="true"] {
    color: var(--accent);
  }
  @media (max-width: 960px) {
    .layout {
      grid-template-columns: 1fr;
    }
    .price {
      order: -1;
    }
    .imports {
      margin: 0.6rem auto;
      padding: 0;
    }
    .card,
    aside {
      padding: 1.15rem;
    }
    h1 {
      font-size: 1.55rem;
    }
    ol {
      gap: 0.45rem;
    }
  }
  @media (max-width: 560px) {
    li {
      min-width: 0;
      gap: 0.25rem;
    }
    li.active {
      flex: 1 0 auto;
    }
    li:not(.active) span {
      display: none;
    }
    .pair:not(.providers) {
      grid-template-columns: 1fr;
    }
    .providers {
      gap: 0.4rem;
    }
    .providers button {
      font-size: 0.8rem;
      gap: 0.35rem;
    }
    .entry {
      padding-inline: 0.2rem;
      gap: 0.55rem;
    }
    .row {
      gap: 0.55rem;
    }
  }
</style>
