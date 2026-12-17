import { Controller, Get, Query, Req } from '@nestjs/common';
import { ApiOkResponse, ApiOperation } from '@nestjs/swagger';
import { AnnouncementListQueryDto, AnnouncementListResponseDto } from '../dto/announcement.dto.js';
import { PublicRoute, type SessionRequest } from '../middleware/session.guard.js';
import { AnnouncementService } from '../services/announcement.service.js';

@Controller('/futo-backups/announcements')
export class AnnouncementController {
  constructor(private readonly service: AnnouncementService) {}

  @Get()
  @PublicRoute()
  @ApiOkResponse({ type: AnnouncementListResponseDto })
  @ApiOperation({
    operationId: 'futoBackupsGetAnnouncements',
    summary: 'Get announcements',
    description:
      'Retrieve the FUTO Backups staff announcements for this host; signed-out visitors only get the ones meant for them.',
  })
  getAnnouncements(
    @Req() request: SessionRequest,
    @Query() { app }: AnnouncementListQueryDto,
  ): Promise<AnnouncementListResponseDto> {
    return this.service.list(app, request.session);
  }
}
