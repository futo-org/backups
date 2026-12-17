<script lang="ts">
  import FormatBytes from "$lib/components/util/FormatBytes.svelte";
  import YuccaContext from "$lib/components/util/YuccaContext.svelte";
  import { SocketEvent } from "$lib/events";
  import type { BackendDto } from "$lib/fetch-client";
  import { useBackendEventHandler } from "$lib/services/backend.service";
  import { useCreateSession } from "$lib/services/session.service";

  const session = useCreateSession();
  const { onBackendCreate } = useBackendEventHandler();

  let loginResult = $state("");

  const login = () =>
    session.mutateAsync("token").then(
      () => (loginResult = "Logged in"),
      () => (loginResult = "Login failed"),
    );

  const link = () =>
    onBackendCreate(
      new SocketEvent<{ backend: BackendDto }>("BackendCreate", {
        backend: {
          id: "cloud",
          type: "yucca",
          description: "FUTO Backups",
          isOnline: true,
        },
      }),
    );
</script>

<YuccaContext>
  <FormatBytes bytes={1_000_000} />
  <button onclick={login}>Log in</button>
  <button onclick={link}>Link account</button>
  <span>{loginResult}</span>
</YuccaContext>
