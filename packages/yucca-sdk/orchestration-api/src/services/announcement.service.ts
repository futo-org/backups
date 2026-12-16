import { listAnnouncements, type AnnouncementApp } from '@futo-org/backups-api-client';
import { Injectable } from '@nestjs/common';
import { YuccaBackend } from '../backends/yucca.backend.js';
import { REPOSITORY_DEFAULT_CLOUD_UUID } from '../const.js';
import { AnnouncementListResponseDto } from '../dto/announcement.dto.js';
import { BackendRepository } from '../repositories/backend.repository.js';
import { LoggingRepository } from '../repositories/logging.repository.js';
import { yuccaWellKnown } from '../wellKnown.js';
import { SessionService, type Session } from './session.service.js';

const ANNOUNCEMENTS_TIMEOUT_MS = 10_000;

@Injectable()
export class AnnouncementService {
  constructor(
    private readonly backends: BackendRepository,
    private readonly sessions: SessionService,
    private readonly logger: LoggingRepository,
  ) {
    this.logger.setContext(AnnouncementService.name);
  }

  async list(app: AnnouncementApp, session?: Session): Promise<AnnouncementListResponseDto> {
    const signal = AbortSignal.timeout(ANNOUNCEMENTS_TIMEOUT_MS);
    try {
      const cloud = await this.backends.getBackend(REPOSITORY_DEFAULT_CLOUD_UUID);
      const backend = cloud?.backend instanceof YuccaBackend ? cloud.backend : undefined;
      const signedOut = !session && this.sessions.isRequired(await this.sessions.cloudConfiguration());
      const { items } =
        backend && !signedOut
          ? await backend.getAnnouncements(app, signal)
          : await listAnnouncements(app, {
              baseUrl: backend ? await backend.getBaseUrl() : await yuccaWellKnown.getBaseUrl(),
              signal,
            });
      return { items };
    } catch (error) {
      this.logger.warn('Failed to load FUTO Backups announcements', error);
      return { items: [] };
    }
  }
}
