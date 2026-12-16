import { Controller, Get, Query } from '@nestjs/common';
import { ApiOkResponse, ApiOperation } from '@nestjs/swagger';
import { AnnouncementListQueryDto, AnnouncementListResponseDto } from '../dto/announcement.dto.js';
import { AnnouncementService } from '../services/announcement.service.js';

@Controller('/futo-backups/announcements')
export class AnnouncementController {
  constructor(private readonly service: AnnouncementService) {}

  @Get()
  @ApiOkResponse({ type: AnnouncementListResponseDto })
  @ApiOperation({
    operationId: 'futoBackupsGetAnnouncements',
    summary: 'Get announcements',
    description: 'Retrieve the FUTO Backups staff announcements that apply to this host and account.',
  })
  getAnnouncements(@Query() { app }: AnnouncementListQueryDto): Promise<AnnouncementListResponseDto> {
    return this.service.list(app);
  }
}
