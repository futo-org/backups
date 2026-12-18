<script lang="ts">
  import OnboardingBootstrapError from "$lib/components/onboarding/OnboardingBootstrapError.svelte";
  import OnboardingStepBetaDisclaimer from "$lib/components/onboarding/steps/OnboardingStepBetaDisclaimer.svelte";
  import OnboardingStepChooseStorage from "$lib/components/onboarding/steps/OnboardingStepChooseStorage.svelte";
  import OnboardingStepConnectAccount from "$lib/components/onboarding/steps/OnboardingStep2ConnectAccount.svelte";
  import OnboardingStepSaveRecoveryKey from "$lib/components/onboarding/steps/OnboardingStep3SaveRecoveryKey.svelte";
  import OnboardingStepConfirmRecoveryKey from "$lib/components/onboarding/steps/OnboardingStepConfirmRecoveryKey.svelte";
  import OnboardingStepFirstBackup from "$lib/components/onboarding/steps/OnboardingStep4FirstBackup.svelte";
  import OnboardingStepImportRecoveryKey from "$lib/components/onboarding/steps/OnboardingStepImportRecoveryKey.svelte";
  import OnboardingStepModal from "$lib/components/onboarding/steps/OnboardingStepModal.svelte";
  import OnboardingStepTelemetry from "$lib/components/onboarding/steps/OnboardingStepTelemetry.svelte";
  import { type OnboardingStatusResponseDto } from "$lib/fetch-client";
  import {
    handleSetupS3Storage,
    handleStartYuccaLogin,
  } from "$lib/services/backend.service";
  import {
    IMMICH_DEFAULT_CRON,
    useConfigureAndStartImmichIntegration,
  } from "$lib/services/integrations.service";
  import {
    handleConfirmRecoveryKey,
    handleCurrentRecoveryKey,
    handleOnboardingStatus,
  } from "$lib/services/onboarding.service";
  import { handleCreateBackup } from "$lib/services/repository.service";
  import { useSchedules } from "$lib/services/schedule.service";
  import { LoadingSpinner } from "@immich/ui";
  import { onMount, type Snippet } from "svelte";
  import { t } from "svelte-i18n-lingui";

  type Stage =
    | "idle"
    | "telemetry"
    | "storage"
    | "storage-s3"
    | "connect"
    | "key"
    | "key-import"
    | "key-confirm"
    | "backup"
    | "disclaimer"
    | "finished";

  type Props = {
    fallback: Snippet<[() => void]>;
    children: Snippet;
  };

  const { fallback, children }: Props = $props();

  let code = $state("");
  let status: OnboardingStatusResponseDto | undefined = $state();
  let stage: Stage = $state("idle");
  let confirming = $state(false);
  let repositoryId = $state("");
  let storage: "futo" | "s3" = $state("futo");
  let backendId: string | undefined = $state();

  const defaults = useConfigureAndStartImmichIntegration();

  const schedules = useSchedules();

  onMount(() => {
    handleOnboardingStatus().then(async (data) => {
      status = data;

      if (data.status !== "ready") {
        return;
      }

      if (data.hasOnboardedKey) {
        if (data.hasBackup) {
          stage = "finished";
          return;
        }
      } else {
        const { recoveryKey } = await handleCurrentRecoveryKey();
        code = recoveryKey;
      }
    });
  });

  const onStart = () =>
    (stage = status?.hasTelemetry === "none" ? "telemetry" : "storage");
  const onCancel = () => (stage = "idle");

  const afterTelemetry = () =>
    (stage =
      status?.hasOnboardedKey && status.hasBackup ? "finished" : "storage");

  const onBackendReady = (readyBackendId: string) => {
    backendId = readyBackendId;
    stage = status?.hasOnboardedKey ? "disclaimer" : "key";
  };

  const onConnect = () => {
    handleStartYuccaLogin(onBackendReady);
  };

  const onChooseStorage = async (chosen: "futo" | "s3") => {
    storage = chosen;
    if (chosen === "futo") {
      stage = "connect";
      return;
    }
    stage = "storage-s3";
    await handleSetupS3Storage(onBackendReady);
    if (stage === "storage-s3") {
      stage = "storage";
    }
  };

  const onConfirmKey = async () => {
    confirming = true;

    try {
      await handleConfirmRecoveryKey();
      stage = "disclaimer";
    } finally {
      confirming = false;
    }
  };

  const onCreateBackup = () =>
    defaults.mutate(backendId, { onSuccess: (integration) => {
        repositoryId = integration.repositoryId;
        stage = "backup";
      }
    });

  const onClose = () => (stage = "finished");

  const onStartBackup = () => {
    onClose();
    handleCreateBackup(repositoryId).catch(() => void 0);
  };
</script>

{#if status === undefined || status.status === "not-ready"}
  <div class="flex h-full items-center justify-center p-8">
    <LoadingSpinner />
  </div>
{:else if stage === "finished"}
  {@render children()}
{:else}
  {@render fallback(onStart)}
{/if}

{#if status?.status === "error" && stage !== "idle"}
  <OnboardingBootstrapError error={status.error} onQuit={onCancel} />
{:else if stage === "telemetry"}
  <OnboardingStepModal
    title={$t`Telemetry required during the beta`}
    onClose={onCancel}
  >
    <OnboardingStepTelemetry onContinue={afterTelemetry} {onCancel} />
  </OnboardingStepModal>
{:else if stage === "storage"}
  <OnboardingStepModal
    title={$t`Choose where your backups live`}
    size="giant"
    onClose={onCancel}
  >
    <OnboardingStepChooseStorage
      onConfirm={(chosen) => void onChooseStorage(chosen)}
    />
  </OnboardingStepModal>
{:else if stage === "connect"}
  <OnboardingStepModal
    title={$t`Connect your FUTO account`}
    onClose={onCancel}
  >
    <OnboardingStepConnectAccount {onConnect} />
  </OnboardingStepModal>
{:else if stage === "key"}
  <OnboardingStepModal title={$t`Save your recovery key`} onClose={onCancel}>
    <OnboardingStepSaveRecoveryKey
      {code}
      onContinue={() => (stage = "key-confirm")}
      onImportKey={() => (stage = "key-import")}
    />
  </OnboardingStepModal>
{:else if stage === "key-import"}
  <OnboardingStepModal title={$t`Import recovery key`} onClose={onCancel}>
    <OnboardingStepImportRecoveryKey
      onBack={() => (stage = "key")}
      onImported={(key) => {
        code = key;
        void onConfirmKey();
      }}
      {onCancel}
    />
  </OnboardingStepModal>
{:else if stage === "key-confirm"}
  <OnboardingStepModal
    title={$t`Confirm your recovery key`}
    onClose={onCancel}
  >
    <OnboardingStepConfirmRecoveryKey
      {code}
      loading={confirming}
      onConfirm={onConfirmKey}
      onBack={() => (stage = "key")}
    />
  </OnboardingStepModal>
{:else if stage === "backup"}
  <OnboardingStepModal title={$t`Start your first backup`} {onClose}>
    <OnboardingStepFirstBackup
      cron={IMMICH_DEFAULT_CRON}
      defaults={schedules.data?.defaults}
      tz={schedules.data?.tz}
      storageLocation={storage === "s3" ? $t`S3 storage` : $t`FUTO Cloud`}
      {onStartBackup}
    />
  </OnboardingStepModal>
{:else if stage === "disclaimer"}
  <OnboardingStepModal
    title={$t`FUTO Backups is in beta`}
    size="medium"
    onClose={onCancel}
  >
    <OnboardingStepBetaDisclaimer
      onConfirm={onCreateBackup}
      loading={defaults.isPending}
    />
  </OnboardingStepModal>
{/if}
