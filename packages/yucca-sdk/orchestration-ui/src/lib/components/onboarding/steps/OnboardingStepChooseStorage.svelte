<script lang="ts">
  import { Button, Heading, HStack, Icon, Stack, Text } from "@immich/ui";
  import { mdiCheckCircle, mdiCloseCircle } from "@mdi/js";
  import { t } from "svelte-i18n-lingui";
  import OnboardingStepLayout from "./OnboardingStepLayout.svelte";

  type Props = {
    onConfirm: (storage: "futo" | "s3") => void;
  };

  const { onConfirm }: Props = $props();

  const features = $derived([$t`Subscription`, $t`FUTO Account`, $t`Hosted`]);

  const options = $derived([
    {
      title: $t`FUTO Cloud`,
      description: $t`Hosted cloud backup storage from FUTO.`,
      storage: "futo" as const,
      included: true,
    },
    {
      title: $t`S3 Bucket`,
      description: $t`Store backups on storage you manage.`,
      storage: "s3" as const,
      included: false,
    },
    {
      title: $t`Buddy Backups`,
      description: $t`Store backups on storage shared by someone you trust.`,
      storage: undefined,
      included: false,
    },
  ]);
</script>

<OnboardingStepLayout
  description={$t`Select where a copy of your Immich library should be stored.`}
  actions={[]}
  badge={false}
>
  <div class="grid gap-6 md:grid-cols-3">
    {#each options as option (option.title)}
      <Stack
        gap={6}
        class="rounded-2xl border p-6 {option.storage
          ? 'border-primary border-2'
          : 'border-primary/30'}"
      >
        <Stack gap={1}>
          <Heading tag="h3" size="tiny" fontWeight="semi-bold"
            >{option.title}</Heading
          >
          <Text>{option.description}</Text>
        </Stack>

        <Stack gap={2} class="grow">
          {#each features as feature (feature)}
            <HStack gap={3} class="items-center">
              <Icon
                icon={option.included ? mdiCheckCircle : mdiCloseCircle}
                title={option.included ? $t`Included` : $t`Not included`}
                size="1.5em"
                class="shrink-0 {option.included
                  ? 'text-primary'
                  : 'text-primary/40'}"
              />
              <Text>{feature}</Text>
            </HStack>
          {/each}
        </Stack>

        {#if option.storage}
          {@const storage = option.storage}
          <Button
            shape="round"
            fullWidth
            aria-label={$t({
              message: "Confirm {storage}",
              values: { storage: option.title },
            })}
            onclick={() => onConfirm(storage)}>{$t`Confirm`}</Button
          >
        {:else}
          <Button shape="round" variant="outline" fullWidth disabled
            >{$t`Coming soon`}</Button
          >
        {/if}
      </Stack>
    {/each}
  </div>
</OnboardingStepLayout>
