<script lang="ts">
  import {
    getBillingOverview,
    getBillingPaymentFailureDetails,
    type BillingOverviewDto,
    type BillingPaymentFailureDetailsDto,
  } from '$lib/api/fetch-client';
  import BillingCustomer from '$lib/billing/BillingCustomer.svelte';
  import { daysSince, noticeLabels, subscriptionBadge } from '$lib/billing/dashboard';
  import DashboardList from '$lib/billing/DashboardList.svelte';
  import EmptyState from '$lib/components/EmptyState.svelte';
  import PageHeader from '$lib/components/PageHeader.svelte';
  import {
    formatBytes,
    formatDateTime,
    formatMoney,
    formatNumber,
    formatRelative,
    formatUtcDate,
  } from '$lib/utils/format';
  import { handleError } from '$lib/utils/handle-error';
  import {
    Badge,
    Button,
    Card,
    CardBody,
    CardHeader,
    CardTitle,
    Heading,
    Link,
    LoadingSpinner,
    Table,
    TableBody,
    TableCell,
    TableHeader,
    TableHeading,
    TableRow,
    Text,
  } from '@immich/ui';
  import { mdiRefresh } from '@mdi/js';
  import { onMount } from 'svelte';

  let overview = $state<BillingOverviewDto | null>(null);
  let details = $state<BillingPaymentFailureDetailsDto | null>(null);
  let detailsFailed = $state(false);
  let loading = $state(true);
  let failed = $state(false);

  const failureDetails = $derived(new Map(details?.items.map((item) => [item.subscriptionId, item]) ?? []));

  const loadDetails = async () => {
    detailsFailed = false;
    try {
      details = await getBillingPaymentFailureDetails();
    } catch (error) {
      console.error(error);
      detailsFailed = true;
    }
  };

  const load = async () => {
    loading = true;
    failed = false;
    try {
      overview = await getBillingOverview();
    } catch (error) {
      failed = true;
      handleError(error, 'Failed to load billing');
    } finally {
      loading = false;
    }
  };

  const refresh = () => Promise.all([load(), loadDetails()]);

  onMount(() => {
    void refresh();
  });

  const usage = (megabyteMonths: number) => `${formatBytes(megabyteMonths * 1_000_000)}-months`;
</script>

{#snippet kpi(label: string, value: number, detail: string, href?: string)}
  <Card class="h-full">
    <CardBody>
      <Text color="muted" size="small">{label}</Text>
      <Heading size="large" tag="p">
        {#if href}
          <Link {href}>{formatNumber(value)}</Link>
        {:else}
          {formatNumber(value)}
        {/if}
      </Heading>
      <Text size="small" color="muted">{detail}</Text>
    </CardBody>
  </Card>
{/snippet}

{#snippet status(subscription: Parameters<typeof subscriptionBadge>[0])}
  {@const badge = subscriptionBadge(subscription)}
  <Badge size="small" color={badge.color}>{badge.label}</Badge>
{/snippet}

<PageHeader
  title="Billing"
  description="Subscriptions, money owed and collected, failed payments, metering health and data retention. Read from our database; decline details come from Stripe."
>
  {#snippet actions()}
    <Button variant="outline" leadingIcon={mdiRefresh} onclick={refresh} disabled={loading}>Refresh</Button>
  {/snippet}
</PageHeader>

{#if !overview}
  <EmptyState {loading} {failed} onRetry={load} message="No billing data." />
{:else}
  {@const counts = overview.subscriptions}
  {@const metering = overview.metering}
  {@const notices = overview.notices}
  <Text size="small" color="muted" class="mb-4">
    As of {formatDateTime(overview.generatedAt)}. "Recently" means the last {overview.recentDays} days.
  </Text>

  <div class="mb-6 grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-6">
    {@render kpi('Active subscriptions', counts.active, `${formatNumber(counts.pastDue)} past due`)}
    {@render kpi('Incomplete', counts.new, 'First payment not completed')}
    {@render kpi('Inactive', counts.inactive, `${formatNumber(counts.paused)} paused for non-payment`)}
    {@render kpi('Cancelling', counts.cancelling, `${formatNumber(counts.endedRecently)} ended recently`)}
    {@render kpi('Billing customers', overview.customers, 'Have a Stripe customer')}
    {@render kpi('Free storage', overview.entitledUsers, 'Users with an allowance', '/billing/free-storage')}
  </div>

  <Card class="mb-6">
    <CardHeader>
      <CardTitle tag="h2" size="small">Money by currency</CardTitle>
      <Text size="small" color="muted">
        This period: usage metered so far in open periods, with the minimum charge, before carry-over and tax.
      </Text>
    </CardHeader>
    <CardBody>
      {#if overview.currencies.length === 0}
        <Text color="muted" size="small">Nothing metered, owed or paid yet.</Text>
      {:else}
        <div class="overflow-x-auto">
          <Table striped spacing="small">
            <TableHeader>
              <TableHeading>Currency</TableHeading>
              <TableHeading>This period (est.)</TableHeading>
              <TableHeading>Outstanding</TableHeading>
              <TableHeading>Paid recently</TableHeading>
            </TableHeader>
            <TableBody>
              {#each overview.currencies as row (row.currency)}
                <TableRow>
                  <TableCell>{row.currency.toUpperCase()}</TableCell>
                  <TableCell>{formatMoney(row.currentPeriodEstimate, row.currency)}</TableCell>
                  <TableCell>
                    {formatMoney(row.outstanding, row.currency)}
                    <Text size="tiny" color="muted">{formatNumber(row.outstandingCount)} statements</Text>
                  </TableCell>
                  <TableCell>{formatMoney(row.paidRecently, row.currency)}</TableCell>
                </TableRow>
              {/each}
            </TableBody>
          </Table>
        </div>
      {/if}
    </CardBody>
  </Card>

  <div class="mb-6 grid grid-cols-1 gap-4">
    <DashboardList
      title="Outstanding payments"
      description="Finalised statements still open or marked uncollectible, oldest first."
      total={overview.outstanding.total}
      shown={overview.outstanding.items.length}
      empty="Nothing outstanding."
    >
      <Table striped spacing="small">
        <TableHeader>
          <TableHeading>Customer</TableHeading>
          <TableHeading>Statement</TableHeading>
          <TableHeading>Status</TableHeading>
          <TableHeading>Amount</TableHeading>
          <TableHeading>Age</TableHeading>
        </TableHeader>
        <TableBody>
          {#each overview.outstanding.items as statement (statement.providerInvoiceId)}
            <TableRow>
              <TableCell><BillingCustomer userId={statement.userId} email={statement.email} /></TableCell>
              <TableCell>
                {#if statement.documentUrl}
                  <Link href={statement.documentUrl} target="_blank" rel="noreferrer"
                    >{statement.providerInvoiceId}</Link
                  >
                {:else}
                  {statement.providerInvoiceId}
                {/if}
              </TableCell>
              <TableCell>
                <Badge size="small" color={statement.status === 'open' ? 'warning' : 'danger'}>{statement.status}</Badge
                >
              </TableCell>
              <TableCell>{formatMoney(statement.amount, statement.currency)}</TableCell>
              <TableCell title={formatUtcDate(statement.periodEnd)}>
                {formatNumber(daysSince(statement.periodEnd))} days
              </TableCell>
            </TableRow>
          {/each}
        </TableBody>
      </Table>
    </DashboardList>

    <DashboardList
      title="Failed payments"
      description="Past due subscriptions in their grace period and those paused for non-payment."
      total={overview.paymentFailures.total}
      shown={overview.paymentFailures.items.length}
      empty="No failing payments."
    >
      {#snippet summary()}
        {#if details && !details.enabled}
          <Text size="small" color="muted">Stripe is not configured, so decline details are unavailable.</Text>
        {:else if detailsFailed}
          <Text size="small" color="danger">Couldn't load decline details from Stripe.</Text>
        {:else if details && details.unavailable > 0}
          <Text size="small" color="warning"
            >Stripe did not return details for {details.unavailable} subscriptions.</Text
          >
        {/if}
      {/snippet}
      <Table striped spacing="small">
        <TableHeader>
          <TableHeading>Customer</TableHeading>
          <TableHeading>Status</TableHeading>
          <TableHeading>Failed</TableHeading>
          <TableHeading>Backups</TableHeading>
          <TableHeading>Due / decline</TableHeading>
        </TableHeader>
        <TableBody>
          {#each overview.paymentFailures.items as failure (failure.subscriptionId)}
            {@const detail = failureDetails.get(failure.subscriptionId)}
            <TableRow>
              <TableCell><BillingCustomer userId={failure.userId} email={failure.email} /></TableCell>
              <TableCell>{@render status(failure)}</TableCell>
              <TableCell title={formatDateTime(failure.paymentFailedAt)}
                >{formatRelative(failure.paymentFailedAt)}</TableCell
              >
              <TableCell>
                {#if failure.pausesAt}
                  Pauses {formatUtcDate(failure.pausesAt)}
                {:else if failure.inactiveSince}
                  Paused {formatUtcDate(failure.inactiveSince)}
                {:else}
                  —
                {/if}
              </TableCell>
              <TableCell>
                {#if detail}
                  <div class="flex flex-col">
                    <span>
                      {formatMoney(detail.amountDue, detail.currency)}
                      {#if detail.card}<span class="text-gray-500">· {detail.card.brand} {detail.card.last4}</span>{/if}
                    </span>
                    <Text size="tiny" color="muted">
                      {detail.needsAuthentication ? 'Needs authentication' : (detail.reason ?? 'No reason given')}
                    </Text>
                  </div>
                {:else if details === null && !detailsFailed}
                  <LoadingSpinner size="small" />
                {:else}
                  —
                {/if}
              </TableCell>
            </TableRow>
          {/each}
        </TableBody>
      </Table>
    </DashboardList>
  </div>

  <div class="mb-6 grid grid-cols-1 gap-4 2xl:grid-cols-2">
    <DashboardList
      title="Metering health"
      description="Daily usage not yet reported to Stripe: subscriptions with a day older than {overview.metering
        .staleAfterDays} days or a failed report."
      total={overview.metering.subscriptions.total}
      shown={overview.metering.subscriptions.items.length}
      empty="All usage is reported on time."
    >
      {#snippet summary()}
        <div class="flex flex-wrap gap-x-6 gap-y-1 text-sm">
          <span><span class="font-semibold">{formatNumber(metering.unreportedDays)}</span> days unreported</span>
          <span><span class="font-semibold">{formatNumber(metering.staleDays)}</span> stale</span>
          <span><span class="font-semibold">{formatNumber(metering.failingDays)}</span> with failed reports</span>
          <span>Oldest: {formatUtcDate(metering.oldestUnreportedDay)}</span>
        </div>
      {/snippet}
      <Table striped spacing="small">
        <TableHeader>
          <TableHeading>Customer</TableHeading>
          <TableHeading>Days</TableHeading>
          <TableHeading>Oldest day</TableHeading>
          <TableHeading>Report</TableHeading>
        </TableHeader>
        <TableBody>
          {#each overview.metering.subscriptions.items as row (row.subscriptionId)}
            <TableRow>
              <TableCell><BillingCustomer userId={row.userId} email={row.email} /></TableCell>
              <TableCell>{formatNumber(row.days)}</TableCell>
              <TableCell>{formatUtcDate(row.oldestDay)}</TableCell>
              <TableCell>
                {#if row.reportAttempts > 0}
                  <span class="text-red-600 dark:text-red-400">{row.reportAttempts} attempts</span>
                  {#if row.lastReportError}<Text size="tiny" color="muted">{row.lastReportError}</Text>{/if}
                {:else}
                  Waiting
                {/if}
              </TableCell>
            </TableRow>
          {/each}
        </TableBody>
      </Table>
    </DashboardList>

    <DashboardList
      title="Carried-over balances"
      description="Usage below the minimum charge, carried into the current period and charged once it is due."
      total={overview.carriedOver.total}
      shown={overview.carriedOver.items.length}
      empty="No balances carried over."
    >
      <Table striped spacing="small">
        <TableHeader>
          <TableHeading>Customer</TableHeading>
          <TableHeading>Usage</TableHeading>
          <TableHeading>Amount</TableHeading>
          <TableHeading>Periods</TableHeading>
          <TableHeading>Period ends</TableHeading>
        </TableHeader>
        <TableBody>
          {#each overview.carriedOver.items as row (row.subscriptionId)}
            <TableRow>
              <TableCell><BillingCustomer userId={row.userId} email={row.email} /></TableCell>
              <TableCell>{usage(row.megabyteMonths)}</TableCell>
              <TableCell>{formatMoney(row.amount, row.currency)}</TableCell>
              <TableCell>{formatNumber(row.periods)}</TableCell>
              <TableCell>{formatUtcDate(row.currentPeriodEnd)}</TableCell>
            </TableRow>
          {/each}
        </TableBody>
      </Table>
    </DashboardList>
  </div>

  <div class="mb-6 grid grid-cols-1 gap-4 2xl:grid-cols-2">
    <DashboardList
      title="Upcoming renewals"
      description="Active subscriptions whose period ends within a week."
      total={overview.renewals.total}
      shown={overview.renewals.items.length}
      empty="No periods end this week."
    >
      <Table striped spacing="small">
        <TableHeader>
          <TableHeading>Customer</TableHeading>
          <TableHeading>Currency</TableHeading>
          <TableHeading>Period ends</TableHeading>
        </TableHeader>
        <TableBody>
          {#each overview.renewals.items as row (row.subscriptionId)}
            <TableRow>
              <TableCell><BillingCustomer userId={row.userId} email={row.email} /></TableCell>
              <TableCell>{row.currency.toUpperCase()}</TableCell>
              <TableCell title={formatUtcDate(row.currentPeriodEnd)}>{formatRelative(row.currentPeriodEnd)}</TableCell>
            </TableRow>
          {/each}
        </TableBody>
      </Table>
    </DashboardList>

    <DashboardList
      title="Cancellations"
      description="Scheduled to cancel, and ended recently."
      total={overview.cancellations.total}
      shown={overview.cancellations.items.length}
      empty="No cancellations."
    >
      <Table striped spacing="small">
        <TableHeader>
          <TableHeading>Customer</TableHeading>
          <TableHeading>Status</TableHeading>
          <TableHeading>When</TableHeading>
          <TableHeading>Reason</TableHeading>
        </TableHeader>
        <TableBody>
          {#each overview.cancellations.items as row (row.subscriptionId)}
            <TableRow>
              <TableCell><BillingCustomer userId={row.userId} email={row.email} /></TableCell>
              <TableCell>{@render status(row)}</TableCell>
              <TableCell>
                {#if row.endedAt}
                  Ended {formatUtcDate(row.endedAt)}
                {:else}
                  Ends {formatUtcDate(row.cancelAt)}
                {/if}
              </TableCell>
              <TableCell>{row.inactiveReason === 'payment_failed' ? 'Payment failed' : '—'}</TableCell>
            </TableRow>
          {/each}
        </TableBody>
      </Table>
    </DashboardList>
  </div>

  <div class="mb-6 grid grid-cols-1 gap-4">
    <DashboardList
      title="Data retention"
      description="Backups stopped by non-payment or cancellation: data is kept 30 days, then may be deleted, and is deleted by 90 days."
      total={overview.retention.total}
      shown={overview.retention.items.length}
      empty="Nobody's data is in retention."
    >
      <Table striped spacing="small">
        <TableHeader>
          <TableHeading>Customer</TableHeading>
          <TableHeading>Stopped</TableHeading>
          <TableHeading>Retention</TableHeading>
          <TableHeading>Deleted by</TableHeading>
          <TableHeading>Last notice</TableHeading>
        </TableHeader>
        <TableBody>
          {#each overview.retention.items as row (row.subscriptionId)}
            {@const deletable = new Date(row.keptUntil).getTime() <= Date.now()}
            <TableRow>
              <TableCell><BillingCustomer userId={row.userId} email={row.email} /></TableCell>
              <TableCell>{formatUtcDate(row.stoppedAt)}</TableCell>
              <TableCell>
                <Badge size="small" color={deletable ? 'danger' : 'warning'}>
                  {deletable ? 'May be deleted' : `Kept until ${formatUtcDate(row.keptUntil)}`}
                </Badge>
              </TableCell>
              <TableCell>{formatUtcDate(row.deletedBy)}</TableCell>
              <TableCell>
                {#if row.lastNotice}
                  {noticeLabels[row.lastNotice.kind]}
                  <Text size="tiny" color="muted">{formatRelative(row.lastNotice.createdAt)}</Text>
                {:else}
                  None
                {/if}
              </TableCell>
            </TableRow>
          {/each}
        </TableBody>
      </Table>
    </DashboardList>

    <DashboardList
      title="Billing notices"
      description="Notices the worker recorded, most recent first."
      total={overview.notices.recent.total}
      shown={overview.notices.recent.items.length}
      empty="No billing notices recorded yet."
    >
      {#snippet summary()}
        {#if notices.counts.length > 0}
          <div class="flex flex-wrap gap-2">
            {#each notices.counts as count (count.kind)}
              <Badge size="small" color="secondary"
                >{noticeLabels[count.kind]}: {formatNumber(count.count)} recently</Badge
              >
            {/each}
          </div>
        {/if}
      {/snippet}
      <Table striped spacing="small">
        <TableHeader>
          <TableHeading>Customer</TableHeading>
          <TableHeading>Notice</TableHeading>
          <TableHeading>Recorded</TableHeading>
        </TableHeader>
        <TableBody>
          {#each overview.notices.recent.items as notice (notice.id)}
            <TableRow>
              <TableCell><BillingCustomer userId={notice.userId} email={notice.email} /></TableCell>
              <TableCell>{noticeLabels[notice.kind]}</TableCell>
              <TableCell title={formatDateTime(notice.createdAt)}>{formatRelative(notice.createdAt)}</TableCell>
            </TableRow>
          {/each}
        </TableBody>
      </Table>
    </DashboardList>
  </div>
{/if}
