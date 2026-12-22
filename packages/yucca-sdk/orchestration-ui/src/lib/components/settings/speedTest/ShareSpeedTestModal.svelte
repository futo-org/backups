<script lang="ts">
  import type { SpeedTestImageTheme, SpeedTestResultDto } from "$lib/fetch-client";
  import { modalIcon } from "$lib/host";
  import { useSpeedTestImage } from "$lib/services/speedTest.service";
  import { getReadableErrorMessage } from "$lib/utils/handle-error";
  import { canCopyImages, copyImage, saveImage } from "$lib/utils/image";
  import {
    formatFastestSpeed,
    formatLatency,
    formatLoadedLatency,
    getSpeedTestImageName,
  } from "$lib/utils/speedTest";
  import {
    Alert,
    Button,
    HStack,
    LoadingSpinner,
    Modal,
    ModalBody,
    ModalFooter,
    Stack,
    Text,
  } from "@immich/ui";
  import { mdiContentCopy, mdiDownload } from "@mdi/js";
  import { t } from "svelte-i18n-lingui";

  type Props = {
    result: SpeedTestResultDto;
    onClose: () => void;
  };

  const { result, onClose }: Props = $props();

  let theme = $state<SpeedTestImageTheme>("dark");
  let imageUrl = $state<string>();

  const image = useSpeedTestImage(
    () => result.id,
    () => theme,
  );
  const themes = $derived([
    { value: "dark", label: $t`Dark` },
    { value: "light", label: $t`Light` },
  ] as const);
  const speeds = $derived(
    $t({
      message: "Speed test result: upload {upload}, download {download}",
      values: {
        upload: formatFastestSpeed(result.upload) ?? "",
        download: (result.download && formatFastestSpeed(result.download)) ?? "",
      },
    }),
  );
  const description = $derived(
    [speeds, formatLatency(result), formatLoadedLatency(result)]
      .filter(Boolean)
      .join(". "),
  );

  $effect(() => {
    if (!image.data) {
      imageUrl = undefined;
      return;
    }

    const url = URL.createObjectURL(image.data);
    imageUrl = url;
    return () => URL.revokeObjectURL(url);
  });
</script>

<Modal
  icon={modalIcon()}
  title={$t`Share your speed test`}
  size="medium"
  {onClose}
>
  <ModalBody>
    <Stack gap={4}>
      <Text size="small">
        {$t`The image shows your speeds, latency, jitter and the date, and nothing that identifies you or your network.`}
      </Text>

      <div role="group" aria-label={$t`Image style`} class="flex gap-2">
        {#each themes as { value, label } (value)}
          <Button
            shape="round"
            size="small"
            color={theme === value ? "primary" : "secondary"}
            variant={theme === value ? "filled" : "outline"}
            aria-pressed={theme === value}
            onclick={() => (theme = value)}
          >
            {label}
          </Button>
        {/each}
      </div>

      {#if image.isError}
        <Alert color="danger" size="small">
          <Text size="small">{getReadableErrorMessage(image.error)}</Text>
        </Alert>
      {:else}
        <div
          class="border-dark/10 flex aspect-[1200/630] w-full items-center justify-center overflow-hidden rounded-xl border"
        >
          {#if imageUrl}
            <img src={imageUrl} alt={description} class="size-full" />
          {:else}
            <LoadingSpinner />
          {/if}
        </div>
      {/if}
    </Stack>
  </ModalBody>
  <ModalFooter>
    <HStack fullWidth class="flex-wrap justify-end">
      {#if canCopyImages()}
        <Button
          shape="round"
          color="secondary"
          leadingIcon={mdiContentCopy}
          disabled={!image.data}
          onclick={() => image.data && copyImage(image.data)}
        >
          {$t`Copy`}
        </Button>
      {/if}
      <Button
        shape="round"
        leadingIcon={mdiDownload}
        disabled={!image.data}
        onclick={() =>
          image.data && saveImage(image.data, getSpeedTestImageName(result, theme))}
      >
        {$t`Save`}
      </Button>
    </HStack>
  </ModalFooter>
</Modal>
