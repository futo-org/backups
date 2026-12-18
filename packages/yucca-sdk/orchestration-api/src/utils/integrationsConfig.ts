import type { IntegrationsResponseDto } from '../dto/integrations.dto.js';
import type { ModuleConfigRepository } from '../repositories/moduleConfig.repository.js';
import type { RepositoryIntegrationImmichRepository } from '../repositories/repositoryIntegrationImmich.repository.js';

export const getIntegrationsConfig = async (
  moduleConfig: ModuleConfigRepository,
  repositoryIntegrationImmich: RepositoryIntegrationImmichRepository,
): Promise<IntegrationsResponseDto> => {
  const { immichIntegration: immichState } = moduleConfig.get();
  const immichIntegration = await repositoryIntegrationImmich.get();

  return {
    immichState: immichState
      ? { dataPath: immichState.dataPath, dataFolders: immichState.dataFolders, libraries: immichState.libraries }
      : undefined,
    immichIntegration,
  };
};
