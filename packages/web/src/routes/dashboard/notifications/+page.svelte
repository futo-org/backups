<script lang="ts">
  import BackupNotificationPreferencesForm from "$lib/components/notifications/BackupNotificationPreferencesForm.svelte";
  import WebhookEndpoints from "$lib/components/webhooks/WebhookEndpoints.svelte";
  import { CONNECTION_TYPES } from "$lib/components/connections/connection-types";
  import { handleError } from "$lib/utils/handle-error";
  import {
    resetConnectionBackupNotifications,
    updateBackupNotificationDefaults,
    updateConnectionBackupNotifications,
    type BackupNotificationPreferencesDto,
    type BackupNotificationSettingsDto,
    type ConnectionBackupNotificationsDto,
  } from "@futo-org/backups-api-client";
  import {
    Alert,
    Card,
    CardBody,
    Field,
    Heading,
    HStack,
    Icon,
    Stack,
    Switch,
    Text,
  } from "@immich/ui";
  import { mdiConnection } from "@mdi/js";
  import { t } from "svelte-i18n-lingui";

  const { data } = $props();

  let settings = $derived(data.settings);
  let saving = $state(false);

  const iconFor = (type: string) =>
    CONNECTION_TYPES.find((meta) => meta.type === type)?.icon ?? mdiConnection;

  const save = async (
    optimistic: BackupNotificationSettingsDto,
    request: () => Promise<BackupNotificationSettingsDto>,
  ) => {
    const previous = settings;
    settings = optimistic;
    saving = true;
    try {
      settings = await request();
    } catch (error) {
      settings = previous;
      handleError(error, $t`Unable to save your notification settings.`);
    } finally {
      saving = false;
    }
  };

  const withConnection = (
    connectionId: string,
    override: BackupNotificationPreferencesDto | null,
  ): BackupNotificationSettingsDto => ({
    ...settings,
    connections: settings.connections.map((connection) =>
      connection.connectionId === connectionId
        ? { ...connection, override }
        : connection,
    ),
  });

  const saveDefaults = (defaults: BackupNotificationPreferencesDto) =>
    save({ ...settings, defaults }, () =>
      updateBackupNotificationDefaults(defaults),
    );

  const saveOverride = (
    { connectionId }: ConnectionBackupNotificationsDto,
    override: BackupNotificationPreferencesDto,
  ) =>
    save(withConnection(connectionId, override), () =>
      updateConnectionBackupNotifications(connectionId, override),
    );

  const useDefaults = (
    connection: ConnectionBackupNotificationsDto,
    enabled: boolean,
  ) =>
    enabled
      ? save(withConnection(connection.connectionId, null), () =>
          resetConnectionBackupNotifications(connection.connectionId),
        )
      : saveOverride(connection, settings.defaults);
</script>

<svelte:head
  ><title>{$t`Notifications`} &middot; FUTO Backups</title></svelte:head
>

<Stack gap={6}>
  <Stack gap={2}>
    <Heading tag="h1" size="medium">{$t`Notifications`}</Heading>
    <Text color="muted"
      >{$t`Choose which backup results we email to ${settings.email}.`}</Text
    >
  </Stack>

  {#if !settings.emailEnabled}
    <Alert color="warning"
      >{$t`Email delivery isn't set up on this server, so no notifications will be sent.`}</Alert
    >
  {/if}

  <Card>
    <CardBody>
      <Stack gap={4}>
        <Stack gap={1}>
          <Heading tag="h2" size="tiny">{$t`All connections`}</Heading>
          <Text size="small" color="muted"
            >{$t`Applies to every connection that doesn't have its own settings.`}</Text
          >
        </Stack>
        <BackupNotificationPreferencesForm
          preferences={settings.defaults}
          disabled={saving}
          onChange={saveDefaults}
        />
      </Stack>
    </CardBody>
  </Card>

  {#if settings.connections.length > 0}
    <Stack gap={2}>
      <Heading tag="h2" size="tiny" class="px-1">{$t`Per connection`}</Heading>

      {#each settings.connections as connection (connection.connectionId)}
        <Card>
          <CardBody>
            <Stack gap={4}>
              <HStack class="justify-between">
                <HStack>
                  <Icon icon={iconFor(connection.connectionType)} />
                  <Text fontWeight="semi-bold">{connection.connectionName}</Text
                  >
                </HStack>
                <Field
                  label={$t`Use defaults`}
                  disabled={saving}
                  class="w-auto"
                >
                  <Switch
                    checked={connection.override === null}
                    onCheckedChange={(enabled) =>
                      useDefaults(connection, enabled)}
                  />
                </Field>
              </HStack>

              {#if !connection.reportsSchedule}
                <Text size="small" color="muted"
                  >{$t`This app doesn't report its backup schedule yet, so missed backups can't be detected. Updating the app turns this on.`}</Text
                >
              {/if}

              {#if connection.override}
                <BackupNotificationPreferencesForm
                  preferences={connection.override}
                  disabled={saving}
                  onChange={(override) => saveOverride(connection, override)}
                />
              {/if}
            </Stack>
          </CardBody>
        </Card>
      {/each}
    </Stack>
  {/if}

  <Stack gap={2}>
    <Text size="small" color="muted" class="px-1"
      >{$t`Webhooks send the same backup events to your own URL as signed JSON, for automation and monitoring tools.`}</Text
    >
    <WebhookEndpoints endpoints={data.webhooks} />
  </Stack>
</Stack>
