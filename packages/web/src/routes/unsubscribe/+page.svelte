<script lang="ts">
  import FutoBackupsLogo from "$lib/components/FutoBackupsLogo.svelte";
  import { handleError } from "$lib/utils/handle-error";
  import {
    resubscribeEmail,
    unsubscribeEmail,
  } from "@futo-org/backups-api-client";
  import { Alert, Button, Card, CardBody, Heading, VStack } from "@immich/ui";
  import { t } from "svelte-i18n-lingui";

  let { data } = $props();

  let changed = $state<{ token: string; subscribed: boolean } | null>(null);
  const subscribed = $derived(
    changed?.token === data.token
      ? changed.subscribed
      : (data.subscription?.subscribed ?? false),
  );
  let busy = $state(false);

  const setSubscribed = async (next: boolean) => {
    busy = true;
    try {
      await (next
        ? resubscribeEmail(data.token)
        : unsubscribeEmail(data.token));
      changed = { token: data.token, subscribed: next };
    } catch (error) {
      handleError(error, $t`Unable to update your email preferences.`);
    } finally {
      busy = false;
    }
  };
</script>

<svelte:head
  ><title>{$t`Email preferences`} &middot; FUTO Backups</title></svelte:head
>

<main class="flex min-h-screen items-center justify-center p-4">
  <VStack gap={6} class="w-full max-w-sm items-center">
    <Card>
      <CardBody>
        <VStack>
          <Heading tag="h1"><FutoBackupsLogo class="h-12" /></Heading>
          {#if !data.subscription}
            <Alert color="warning"
              >{$t`This unsubscribe link is invalid. Use the link from a recent FUTO Backups email.`}</Alert
            >
          {:else if data.subscription.bounced}
            <Alert color="warning"
              >{$t`Email to ${data.subscription.email} bounced, so FUTO Backups no longer sends anything to it. Contact support if the address works again.`}</Alert
            >
          {:else if subscribed}
            <p>
              {$t`Stop sending FUTO Backups news and announcements to ${data.subscription.email}?`}
            </p>
            <p class="text-sm">
              {$t`You will still receive essential emails about your account and the service.`}
            </p>
            <Button onclick={() => setSubscribed(false)} disabled={busy}
              >{$t`Unsubscribe`}</Button
            >
          {:else}
            <Alert color="success"
              >{$t`${data.subscription.email} no longer receives FUTO Backups news.`}</Alert
            >
            <p class="text-sm">
              {$t`You will still receive essential emails about your account and the service.`}
            </p>
            <Button
              variant="outline"
              onclick={() => setSubscribed(true)}
              disabled={busy}>{$t`Resubscribe`}</Button
            >
          {/if}
        </VStack>
      </CardBody>
    </Card>
  </VStack>
</main>
