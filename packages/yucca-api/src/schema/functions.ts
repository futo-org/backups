import { registerFunction } from '@immich/sql-tools';

// Rolling-upgrade shim: replicas older than the clientName column insert without it. Drop once none can be running.
export const connections_default_client_name = registerFunction({
  name: 'connections_default_client_name',
  returnType: 'TRIGGER',
  language: 'PLPGSQL',
  body: `
    BEGIN
      NEW."clientName" := COALESCE(NEW."clientName", NEW."name");
      RETURN NEW;
    END`,
});
