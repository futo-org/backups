<script lang="ts">
  import { modalIcon } from "$lib/host";
  import { openUrl } from "$lib/utils/url";
  import Suspense from "$lib/components/util/Suspense.svelte";
  import type { BackendDto } from "$lib/fetch-client";
  import {
    useBackendReferences,
    useDeleteBackend,
  } from "$lib/services/backend.service";
  import { useOnboardingStatus } from "$lib/services/onboarding.service";
  import {
    Alert,
    Button,
    Field,
    HStack,
    Modal,
    ModalBody,
    ModalFooter,
    Stack,
    Switch,
    Text,
  } from "@immich/ui";
  import { plural, t } from "svelte-i18n-lingui";

  type Props = {
    backend: BackendDto;
    onClose: (deleted?: boolean) => void;
  };

  const { backend, onClose }: Props = $props();

  let deleteData = $state(false);
  let deleteBackups = $state(false);

  const query = useBackendReferences(() => backend.id);
  const mutation = useDeleteBackend();
  const onboarding = useOnboardingStatus();

  const isAccount = $derived(backend.type === "yucca");
  const references = $derived(query.data);
  const blocked = $derived(
    !query.isSuccess ||
      !references ||
      (references.immichIntegration && !isAccount),
  );
  const connectionsUrl = $derived(
    isAccount && backend.webUrl
      ? new URL("/dashboard/connections", backend.webUrl).href
      : undefined,
  );

  const onDelete = () =>
    mutation.mutate(
      {
        id: backend.id,
        dto: {
          deleteData,
          detachSchedules: (references?.schedules.length ?? 0) > 0,
          detachImmichIntegration: references?.immichIntegration ?? false,
        },
      },
      {
        onSuccess: () => {
          if (deleteBackups && connectionsUrl) {
            openUrl(connectionsUrl, "_blank");
          }
          onClose(true);
        },
      },
    );

  const names = (items: { name: string }[]) =>
    items.map(({ name }) => name).join(", ");
</script>

<Modal icon={modalIcon()}
  title={isAccount ? $t`Unlink FUTO Backups account` : $t`Remove storage`}
  size="small"
  onClose={() => onClose()}
  closeOnBackdropClick
>
  <ModalBody>
    <Suspense {query}>
      {#snippet children(references)}
        <Stack gap={4}>
          {#if references.immichIntegration && !isAccount}
            <Alert color="warning">
              <Text>
                {$t`Your Immich backup is stored here. Move it to another storage backend in the Immich backup settings first.`}
              </Text>
            </Alert>
          {:else if isAccount}
            <Text>
              {backend.email
                ? $t({
                    message:
                      "This server will stop using the FUTO Backups account {email}.",
                    values: { email: backend.email },
                  })
                : $t`This server will stop using its FUTO Backups account.`}
            </Text>

            {#if references.repositories.length > 0}
              <Text>
                {$plural(references.repositories.length, {
                  one: "It will forget the # backup stored in the account. The backup stays in FUTO Backups; link the account again to import it.",
                  other:
                    "It will forget the # backups stored in the account. The backups stay in FUTO Backups; link the account again to import them.",
                })}
              </Text>

              <Text size="small" color="muted">
                {names(references.repositories)}
              </Text>
            {/if}

            {#if references.immichIntegration}
              <Alert color="warning">
                <Text>
                  {$t`Immich stops backing up to FUTO Backups and its backup schedule is removed. Turn on backups in Immich again to resume.`}
                </Text>
              </Alert>
            {:else if references.schedules.length > 0}
              <Alert color="warning">
                <Text>
                  {$t({
                    message:
                      "These backups will also be taken out of the schedules that use them: {schedules}.",
                    values: { schedules: names(references.schedules) },
                  })}
                </Text>
              </Alert>
            {/if}

            {#if connectionsUrl && references.repositories.length > 0}
              <Field
                label={$t`Also delete the backups`}
                description={$t`Off by default. FUTO Backups opens in a new tab, where you confirm deleting this server and its backups.`}
              >
                <Switch bind:checked={deleteBackups} />
              </Field>
            {/if}

            {#if deleteBackups}
              <Alert color="danger">
                <Text>
                  {$t`On the page that opens, choose Delete connection, then delete it with its backups. This cannot be undone.`}
                </Text>
              </Alert>
            {/if}

            {#if onboarding.data?.requiresAuthentication}
              <Alert color="danger">
                <Text>
                  {$t`This server asks for a FUTO Backups login. After unlinking, anyone who can reach it can open it until you link an account again.`}
                </Text>
              </Alert>
            {/if}
          {:else if references.repositories.length === 0}
            <Text>
              {$t`This server will forget this storage. It holds no backups, so nothing else changes.`}
            </Text>
          {:else}
            <Text>
              {$plural(references.repositories.length, {
                one: "This server will forget this storage and the # backup it holds.",
                other:
                  "This server will forget this storage and the # backups it holds.",
              })}
            </Text>

            <Text size="small" color="muted">
              {names(references.repositories)}
            </Text>

            {#if references.schedules.length > 0}
              <Alert color="warning">
                <Text>
                  {$t({
                    message:
                      "These backups will also be taken out of the schedules that use them: {schedules}.",
                    values: { schedules: names(references.schedules) },
                  })}
                </Text>
              </Alert>
            {/if}

            {#if references.canDeleteData}
              <Field
                label={$t`Also delete the backup data`}
                description={$t`Off by default. Only this server's settings are removed.`}
              >
                <Switch bind:checked={deleteData} />
              </Field>
            {/if}

            {#if deleteData}
              <Alert color="danger">
                <Text>
                  {$t({
                    message:
                      "The backup data in {path} will be permanently deleted. This cannot be undone.",
                    values: { path: backend.description },
                  })}
                </Text>
              </Alert>
            {:else}
              <Text>
                {$t({
                  message:
                    "The backup data stays in {path}. Add this storage again to import it later.",
                  values: { path: backend.description },
                })}
              </Text>
            {/if}
          {/if}
        </Stack>
      {/snippet}
    </Suspense>
  </ModalBody>
  <ModalFooter>
    <HStack fullWidth>
      <Button
        shape="round"
        color="secondary"
        fullWidth
        onclick={() => onClose()}>{$t`Cancel`}</Button
      >
      <Button
        shape="round"
        color="danger"
        fullWidth
        disabled={blocked || mutation.isPending}
        onclick={onDelete}
      >
        {#if isAccount && deleteBackups}
          {$t`Unlink and delete`}
        {:else if isAccount}
          {$t`Unlink account`}
        {:else if deleteData}
          {$t`Delete storage and data`}
        {:else}
          {$t`Remove storage`}
        {/if}
      </Button>
    </HStack>
  </ModalFooter>
</Modal>
