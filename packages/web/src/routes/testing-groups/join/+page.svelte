<script lang="ts">
  import { invalidateAll } from "$app/navigation";
  import FutoBackupsLogo from "$lib/components/FutoBackupsLogo.svelte";
  import { handleError } from "$lib/utils/handle-error";
  import {
    defaults,
    joinTestingGroup,
    type TestingGroupInvitePreviewDto,
  } from "@futo-org/backups-api-client";
  import { Alert, Button, Card, CardBody, Heading, VStack } from "@immich/ui";
  import { t } from "svelte-i18n-lingui";

  let { data } = $props();

  let busy = $state(false);
  let joined = $state<{ name: string; alreadyMember: boolean } | null>(null);

  const signInUrl = $derived(
    defaults.baseUrl +
      "api/auth/oidc/login?" +
      new URLSearchParams({
        redirect: `/testing-groups/join?token=${encodeURIComponent(data.token)}`,
      }).toString(),
  );

  const join = async (invite: TestingGroupInvitePreviewDto) => {
    busy = true;
    try {
      const { alreadyMember } = await joinTestingGroup({ token: data.token });
      joined = { name: invite.name, alreadyMember };
      await invalidateAll();
    } catch (error) {
      handleError(error, $t`Unable to join this testing group.`);
    } finally {
      busy = false;
    }
  };
</script>

<svelte:head
  ><title>{$t`Join a testing group`} &middot; FUTO Backups</title></svelte:head
>

<main class="flex min-h-screen items-center justify-center p-4">
  <VStack gap={6} class="w-full max-w-sm items-center">
    <Card>
      <CardBody>
        <VStack>
          <Heading tag="h1"><FutoBackupsLogo class="h-12" /></Heading>
          {#if joined}
            <Alert color="success"
              >{joined.alreadyMember
                ? $t`You are already part of ${joined.name}.`
                : $t`You joined ${joined.name}. The features it unlocks are turned on for your account.`}</Alert
            >
            <Button href="/dashboard">{$t`Go to your dashboard`}</Button>
          {:else if !data.invite}
            <Alert color="warning"
              >{$t`This testing group invite is invalid, expired or used up. Ask for a new one.`}</Alert
            >
            {#if data.user}
              <Button href="/dashboard">{$t`Go to your dashboard`}</Button>
            {/if}
          {:else}
            {@const invite = data.invite}
            <p>
              {$t`You're invited to ${data.invite.name}, a FUTO Backups testing group. Members get early access to features that are still being tested.`}
            </p>
            {#if data.invite.description}
              <p class="text-sm">{data.invite.description}</p>
            {/if}
            {#if data.user}
              <p class="text-sm">
                {$t`You are signed in as ${data.user.email}.`}
              </p>
              <Button onclick={() => join(invite)} disabled={busy}
                >{$t`Join the group`}</Button
              >
            {:else}
              <p class="text-sm">
                {$t`You need a FUTO Backups account to join.`}
              </p>
              <Button href={signInUrl}>{$t`Sign in to join`}</Button>
            {/if}
          {/if}
        </VStack>
      </CardBody>
    </Card>
  </VStack>
</main>
