<script lang="ts">
  import FutoBackupsLogo from "$lib/components/FutoBackupsLogo.svelte";
  import { page } from "$app/state";
  import { defaults } from "@futo-org/backups-api-client";
  import { Alert, Button, Card, CardBody, Heading, VStack } from "@immich/ui";
  import { t } from "svelte-i18n-lingui";

  let { data } = $props();

  const loginUrl = $derived.by(() => {
    const url = defaults.baseUrl + "api/auth/oidc/login";
    if (data.invite) {
      return url + "?discord_invite=" + encodeURIComponent(data.token);
    }
    const code = page.url.searchParams.get("code")?.trim().toUpperCase();
    return code ? url + "?invite_code=" + encodeURIComponent(code) : url;
  });
</script>

<svelte:head
  ><title>{$t`Join the beta`} &middot; FUTO Backups</title></svelte:head
>

<main class="flex min-h-screen items-center justify-center p-4">
  <VStack gap={6} class="w-full max-w-sm items-center">
    <Card>
      <CardBody>
        <VStack>
          <Heading tag="h1"><FutoBackupsLogo class="h-12" /></Heading>
          {#if data.invite}
            <p>
              {$t`@${data.invite.discordUsername}, you're invited to the FUTO Backups beta. Sign in to join.`}
            </p>
          {:else}
            {#if data.token}
              <Alert color="warning"
                >{$t`This invite link has expired. You can still sign in to join the beta.`}</Alert
              >
            {/if}
            <p>
              {$t`The FUTO Backups beta is open to everyone. Sign in to join.`}
            </p>
          {/if}
          <Button href={loginUrl}>{$t`Join the beta`}</Button>
        </VStack>
      </CardBody>
    </Card>
  </VStack>
</main>
