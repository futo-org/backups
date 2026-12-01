<script lang="ts">
  import { goto, invalidateAll } from "$app/navigation";
  import FutoBackupsLogo from "$lib/components/FutoBackupsLogo.svelte";
  import { handleError } from "$lib/utils/handle-error";
  import { defaults, joinFamily } from "@futo-org/backups-api-client";
  import { Alert, Button, Card, CardBody, Heading, VStack } from "@immich/ui";
  import { t } from "svelte-i18n-lingui";

  let { data } = $props();

  let busy = $state(false);

  const signInUrl = $derived(
    defaults.baseUrl +
      "api/auth/oidc/login?" +
      new URLSearchParams({
        family_invite: data.token,
        redirect: `/family/join?token=${encodeURIComponent(data.token)}`,
      }).toString(),
  );

  const join = async () => {
    busy = true;
    try {
      await joinFamily({ token: data.token });
      await invalidateAll();
      await goto("/dashboard/family");
    } catch (error) {
      handleError(error, $t`Unable to join this family.`);
    } finally {
      busy = false;
    }
  };
</script>

<svelte:head
  ><title>{$t`Join a family`} &middot; FUTO Backups</title></svelte:head
>

<main class="flex min-h-screen items-center justify-center p-4">
  <VStack gap={6} class="w-full max-w-sm items-center">
    <Card>
      <CardBody>
        <VStack>
          <Heading tag="h1"><FutoBackupsLogo class="h-12" /></Heading>
          {#if !data.invite}
            <Alert color="warning"
              >{$t`This family invite is invalid, expired or already used. Ask for a new one.`}</Alert
            >
            {#if data.user}
              <Button href="/dashboard/family">{$t`Go to your family`}</Button>
            {/if}
          {:else}
            <p>
              {$t`${data.invite.ownerName} invited you to their FUTO Backups family. They will pay for the storage your backups use.`}
            </p>
            <p class="text-sm">
              {$t`Your backups stay yours: they are encrypted with a key only you control, and nobody else in the family can see them.`}
            </p>
            {#if data.user}
              <p class="text-sm">
                {$t`You are signed in as ${data.user.email}.`}
              </p>
              <Button onclick={join} disabled={busy}
                >{$t`Join the family`}</Button
              >
            {:else}
              <Button href={signInUrl}>{$t`Sign in to join`}</Button>
            {/if}
          {/if}
        </VStack>
      </CardBody>
    </Card>
  </VStack>
</main>
