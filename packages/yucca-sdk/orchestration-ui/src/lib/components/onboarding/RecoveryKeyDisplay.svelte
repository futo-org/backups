<script lang="ts">
  import { copyToClipboard } from "$lib/utils/clipboard";
  import {
    Button,
    Card,
    CardBody,
    HStack,
    LoadingSpinner,
    Text,
    VStack,
  } from "@immich/ui";
  import {
    mdiAsterisk,
    mdiCheck,
    mdiContentCopy,
    mdiDownloadOutline,
    mdiPrinterOutline,
  } from "@mdi/js";
  import { t } from "svelte-i18n-lingui";

  type Props = {
    code: string;
  };

  const { code: actualCode }: Props = $props();

  const code = $derived(
    (actualCode.toUpperCase().match(/.{1,16}/g) ?? [])
      .map((line) => line.match(/.{1,4}/g)!.join(" "))
      .join("\n"),
  );

  const singleLineCode = $derived(code.replace(/\s+/g, " "));

  let downloaded = $state(false);

  const print = () => window.print();

  const saveFile = async () => {
    const saveWithFilePicker = (
      window as never as { showSaveFilePicker: Function }
    ).showSaveFilePicker;
    if (saveWithFilePicker) {
      const handle = await saveWithFilePicker({
        suggestedName: "backups-recovery-code.txt",
        types: [{ accept: { "text/plain": [".txt"] } }],
      });
      const writable = await handle.createWritable();
      await writable.write(singleLineCode);
      await writable.close();
    } else {
      const blob = new Blob([singleLineCode], { type: "text/plain" });
      const url = URL.createObjectURL(blob);

      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = "backups-recovery-code.txt";
      anchor.click();

      URL.revokeObjectURL(url);
    }

    downloaded = true;
  };

  const copyCode = () => copyToClipboard(singleLineCode);

  const PasswordCredential =
    typeof window !== "undefined"
      ? (window as never as { PasswordCredential: any }).PasswordCredential
      : undefined;

  const storeCredentials = async () => {
    if (PasswordCredential) {
      const cred = new PasswordCredential({
        id: "Backups Recovery Code",
        password: singleLineCode,
        name: "Backups Recovery Code",
      });

      await navigator.credentials.store(cred);
    }
  };
</script>

<Card color="primary" class="shadow-none border-none">
  <CardBody class="flex justify-center py-8">
    {#if code}
      <Text size="large" fontWeight="semi-bold" class="tracking-wider"
        ><pre><code>{code}</code></pre></Text
      >
    {:else}
      <LoadingSpinner />
    {/if}
  </CardBody>
</Card>

<Text size="small" class="text-center">
  {$t`This is one key. It is split across lines only to make it easier to read.`}
</Text>

<VStack>
  <Button
    shape="round"
    variant="outline"
    leadingIcon={downloaded ? mdiCheck : mdiDownloadOutline}
    class={downloaded ? "bg-primary/10" : undefined}
    disabled={!code}
    onclick={saveFile}
  >
    {downloaded ? $t`Downloaded` : $t`Download recovery key`}
  </Button>

  <HStack>
    <Button
      leadingIcon={mdiContentCopy}
      variant="ghost"
      shape="round"
      disabled={!code}
      onclick={copyCode}
    >
      {$t`Copy`}
    </Button>
    <Button
      leadingIcon={mdiPrinterOutline}
      variant="ghost"
      shape="round"
      onclick={print}
    >
      {$t`Print`}
    </Button>
  </HStack>
  {#if PasswordCredential}
    <Button
      leadingIcon={mdiAsterisk}
      variant="ghost"
      shape="round"
      onclick={storeCredentials}
    >
      {$t`Save to password manager`}
    </Button>
  {/if}
</VStack>
