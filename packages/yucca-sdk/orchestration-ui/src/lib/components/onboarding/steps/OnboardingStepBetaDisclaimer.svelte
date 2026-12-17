<script lang="ts">
  import { Checkbox, HStack, Icon, Stack, Text } from "@immich/ui";
  import frameBugSvg from "@material-symbols/svg-400/outlined/frame_bug-fill.svg?raw";
  import hourglassTopSvg from "@material-symbols/svg-400/outlined/hourglass_top-fill.svg?raw";
  import percentDiscountSvg from "@material-symbols/svg-400/outlined/percent_discount-fill.svg?raw";
  import verifiedUserSvg from "@material-symbols/svg-400/outlined/verified_user-fill.svg?raw";
  import { useBilling } from "$lib/services/backend.service";
  import { formatUtcDate } from "$lib/utils/format";
  import { toIconPath } from "$lib/utils/icon";
  import OnboardingStepLayout, {
    type OnboardingStepAction,
  } from "./OnboardingStepLayout.svelte";
  import { t } from "svelte-i18n-lingui";

  type Props = {
    onConfirm: () => void;
    loading?: boolean;
  };

  const { onConfirm, loading = false }: Props = $props();

  let confirm = $state(false);

  const billing = useBilling();

  const pricingNotice = $derived.by(() => {
    if (!billing.isSuccess || !billing.data || billing.data.started) {
      return [];
    }

    const { startsAt } = billing.data;
    return [
      {
        icon: toIconPath(percentDiscountSvg),
        title: startsAt
          ? $t`Free until ${formatUtcDate(startsAt)}`
          : $t`Not charged yet`,
        value: startsAt
          ? $t`Your storage is free until ${formatUtcDate(startsAt)} (UTC).`
          : $t`Your storage isn't charged yet.`,
      },
    ];
  });

  const notices = $derived([
    {
      icon: toIconPath(hourglassTopSvg),
      title: $t`Still in beta`,
      value: $t`FUTO Backups is still in beta, so you may run into rough edges.`,
    },
    ...pricingNotice,
    {
      icon: toIconPath(verifiedUserSvg),
      title: $t`Your backups are kept`,
      value: $t`We will never wipe your backups, including when the beta ends.`,
    },
    {
      icon: toIconPath(frameBugSvg),
      title: $t`Report issues`,
      value: $t`Found a bug? Let us know through Discord or the public GitHub issue tracker.`,
    },
  ]);

  const actions = $derived<OnboardingStepAction[]>([
    {
      label: $t`Create backup`,
      onClick: onConfirm,
      disabled: !confirm,
      loading,
    },
  ]);
</script>

<OnboardingStepLayout
  description={$t`Before continuing, please be aware of the following:`}
  {actions}
  badge={false}
>
  <Stack gap={4}>
    <Stack gap={6} class="bg-primary-50 rounded-2xl p-6">
      {#each notices as notice (notice.title)}
        <HStack gap={4}>
          <Icon
            icon={notice.icon}
            viewBox="0 -960 960 960"
            size="2.4rem"
            class="text-primary mt-1 shrink-0"
          />

          <Stack>
            <Text fontWeight="semi-bold">{notice.title}</Text>
            <Text>{notice.value}</Text>
          </Stack>
        </HStack>
      {/each}
    </Stack>

    <HStack gap={3} class="items-center">
      <Checkbox bind:checked={confirm} id="beta-disclaimer-understood" />
      <Text size="small">
        <label for="beta-disclaimer-understood">
          {$t`I understand FUTO Backups is in beta.`}
        </label>
      </Text>
    </HStack>
  </Stack>
</OnboardingStepLayout>
