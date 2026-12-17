<script lang="ts">
  import { HStack, Icon, Stack, Text } from "@immich/ui";
  import { mdiCheckCircle } from "@mdi/js";
  import OnboardingStepLayout, {
    type OnboardingStepAction,
  } from "./OnboardingStepLayout.svelte";
  import { t } from "svelte-i18n-lingui";

  type Props = {
    onConnect: () => void;
    onLocalStorage?: () => void;
    onS3Storage?: () => void;
  };

  const { onConnect, onLocalStorage, onS3Storage }: Props = $props();

  const outcomes = $derived([
    $t`Link this server to your FUTO Backups account`,
    $t`Store your backups in FUTO Backups`,
    $t`Return you here to finish setup`,
  ]);

  const actions = $derived<OnboardingStepAction[]>([
    { label: $t`Log in with FUTO Backups`, onClick: () => onConnect() },
    {
      label: $t`Use local storage`,
      onClick: () => onLocalStorage?.(),
      $if: () => !!onLocalStorage,
    },
    {
      label: $t`Use S3 storage`,
      onClick: () => onS3Storage?.(),
      $if: () => !!onS3Storage,
    },
  ]);
</script>

<OnboardingStepLayout
  description={onS3Storage
    ? $t`Log in with your FUTO Backups account to store backups in the cloud, or keep them in a folder on this server or in your own S3 bucket.`
    : $t`Log in with your FUTO Backups account to store backups in the cloud, or keep them in a folder on this server.`}
  {actions}
  badge={false}
>
  <Stack gap={3}>
    <Text fontWeight="semi-bold" size="small">{$t`This will:`}</Text>

    {#each outcomes as outcome (outcome)}
      <HStack gap={3} class="items-center">
        <Icon
          icon={mdiCheckCircle}
          size="1.25rem"
          class="text-primary shrink-0"
        />
        <Text size="small">{outcome}</Text>
      </HStack>
    {/each}
  </Stack>
</OnboardingStepLayout>
