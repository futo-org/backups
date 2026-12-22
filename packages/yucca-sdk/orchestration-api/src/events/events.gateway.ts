import { EventEmitter2 } from '@nestjs/event-emitter';
import { OnGatewayConnection, WebSocketGateway, WebSocketServer } from '@nestjs/websockets';
import { Server, Socket } from 'socket.io';
import { BackendDto } from '../dto/backend.dto.js';
import { IntegrationsResponseDto } from '../dto/integrations.dto.js';
import { JobDto, JobProgressDto } from '../dto/job.dto.js';
import { LocalRepositoryDto } from '../dto/repository.dto.js';
import { ScheduleDto } from '../dto/schedule.dto.js';
import { SpeedTestDto } from '../dto/speedTest.dto.js';
import { InternalEvent } from '../enum.js';
import { ModuleConfigRepository } from '../repositories/moduleConfig.repository.js';
import { SessionService } from '../services/session.service.js';

export type GatewayEvent =
  | {
      type: 'BackendCreate';
      backend: BackendDto;
    }
  | {
      type: 'BackendDelete';
      backendId: string;
    }
  | {
      type: 'RepositoryCreate';
      repository: LocalRepositoryDto;
    }
  | {
      type: 'RepositoryUpdate';
      repositoryId: string;
      repository: Partial<LocalRepositoryDto>;
    }
  | {
      type: 'RepositoryDelete';
      repositoryId: string;
    }
  | {
      type: 'IntegrationUpdate';
      integrations: IntegrationsResponseDto;
    }
  | {
      type: 'ScheduleCreate';
      schedule: ScheduleDto;
    }
  | {
      type: 'ScheduleUpdate';
      scheduleId: string;
      schedule: Partial<ScheduleDto>;
    }
  | {
      type: 'ScheduleDelete';
      scheduleId: string;
    }
  | {
      type: 'JobCreate';
      job: JobDto;
    }
  | {
      type: 'JobUpdate';
      jobId: string;
      repositoryId: string;
      job: Partial<JobDto>;
    }
  | {
      type: 'JobTick';
      jobId: string;
      repositoryId: string;
      progress: JobProgressDto;
    }
  | {
      type: 'JobCancel';
      jobId: string;
    }
  | {
      type: 'ConfigUpdate';
    }
  | {
      type: 'ResticEndpointsUpdate';
    }
  | {
      type: 'SpeedTestUpdate';
      test: SpeedTestDto;
    }
  | {
      type: 'SpeedTestCancel';
    };

@WebSocketGateway({
  cors: false,
  path: '/api/futo-backups/socket.io',
  transports: ['websocket'],
})
export class EventsGateway implements OnGatewayConnection {
  constructor(
    private readonly moduleConfig: ModuleConfigRepository,
    private readonly session: SessionService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  @WebSocketServer()
  server?: Server;

  publish(event: GatewayEvent) {
    this.server?.emit(JSON.stringify(event));
    this.eventEmitter.emit(InternalEvent.GatewayEventPublished, event);
    this.moduleConfig.get().onInternalEvent?.(event);
  }

  emit(event: GatewayEvent) {
    this.server?.emit(JSON.stringify(event));
  }

  async handleConnection(client: Socket) {
    try {
      const { user } = await this.authenticate(client);
      if (!user.isAdmin) {
        throw new Error("User isn't admin.");
      }
    } catch {
      client.disconnect();
    }
  }

  private async authenticate(client: Socket) {
    const { authenticate, requireWsAuth } = this.moduleConfig.get();

    if (!authenticate) {
      if (requireWsAuth) {
        throw new Error('Auth function not set');
      }

      const configuration = await this.session.cloudConfiguration();

      if (this.session.isRequired(configuration)) {
        const session = await this.session.fromCookieHeader(client.handshake.headers.cookie, configuration);

        if (!session) {
          throw new Error('No session cookie.');
        }
      }

      return {
        user: {
          isAdmin: true,
        },
      };
    }

    return authenticate(client);
  }
}
