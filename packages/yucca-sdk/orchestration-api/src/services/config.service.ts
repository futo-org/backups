import { Injectable } from '@nestjs/common';
import { REPOSITORY_DEFAULT_CLOUD_UUID } from '../const.js';
import {
  ConfigResponseDto,
  ConfigUpdateRequestDto,
  ConnectionsDto,
  ConnectionsPlacementDto,
  MAX_CONNECTIONS,
  MIN_CONNECTIONS,
} from '../dto/config.dto.js';
import { ConnectionsSource } from '../enum.js';
import { EventsGateway, GatewayEvent } from '../events/events.gateway.js';
import { UNTHROTTLED } from '../proxy/resticProxy.js';
import { ConfigRepository, ResticPlacement } from '../repositories/config.repository.js';
import { ModuleConfigRepository } from '../repositories/moduleConfig.repository.js';
import { RepositoryRepository } from '../repositories/repository.repository.js';

const UNPLACED: ResticPlacement = { siteCode: null, storageClusterCode: null };

@Injectable()
export class ConfigService {
  constructor(
    private readonly config: ConfigRepository,
    private readonly moduleConfig: ModuleConfigRepository,
    private readonly repository: RepositoryRepository,
    private readonly events: EventsGateway,
  ) {}

  async bootstrap() {
    const stored = await this.config.getThrottle();
    if (!stored) {
      return;
    }

    this.moduleConfig.update({ throttle: stored });
  }

  async onEvent(event: GatewayEvent) {
    if (event.type === 'ConfigUpdate') {
      await this.reload();
    }
  }

  async reload() {
    const stored = await this.config.getThrottle();
    if (JSON.stringify(stored) !== JSON.stringify(this.moduleConfig.get().throttle)) {
      this.moduleConfig.update({ throttle: stored });
    }
  }

  async getConfig(): Promise<ConfigResponseDto> {
    return {
      bandwidth: this.moduleConfig.get().throttle ?? UNTHROTTLED,
      connections: await this.getConnections(),
    };
  }

  async updateConfig({ bandwidth, connections }: ConfigUpdateRequestDto): Promise<ConfigResponseDto> {
    if (bandwidth) {
      await this.config.setThrottle(bandwidth);
      this.moduleConfig.update({ throttle: bandwidth });
    }

    if (connections !== undefined) {
      await this.config.setConnectionsOverride(connections);
    }

    this.events.publish({ type: 'ConfigUpdate' });

    return this.getConfig();
  }

  async getCloudConnections(): Promise<number> {
    const override = await this.config.getConnectionsOverride();
    if (override) {
      return override;
    }

    const [repository] = await this.repository.getByBackend(REPOSITORY_DEFAULT_CLOUD_UUID);
    const { connections } = await this.getAutomaticConnections(repository ?? UNPLACED);
    return connections;
  }

  private async getConnections(): Promise<ConnectionsDto> {
    const override = await this.config.getConnectionsOverride();
    const placements = await this.getPlacements();

    return {
      override,
      placements: await Promise.all(
        placements.map(async (placement): Promise<ConnectionsPlacementDto> => {
          const automatic = await this.getAutomaticConnections(placement);
          return {
            ...placement,
            automatic: automatic.connections,
            effective: override ?? automatic.connections,
            source: override ? ConnectionsSource.Override : automatic.source,
          };
        }),
      ),
      min: MIN_CONNECTIONS,
      max: MAX_CONNECTIONS,
    };
  }

  private async getPlacements(): Promise<ResticPlacement[]> {
    const repositories = await this.repository.getAll();
    const placements = new Map(
      repositories.map(({ siteCode, storageClusterCode }) => [
        `${siteCode}/${storageClusterCode}`,
        { siteCode, storageClusterCode },
      ]),
    );

    return placements.size > 0 ? [...placements.values()] : [UNPLACED];
  }

  private async getAutomaticConnections(placement: ResticPlacement) {
    try {
      return await this.config.getAutomaticConnections(placement);
    } catch {
      return this.config.getAutomaticConnections(UNPLACED);
    }
  }
}
