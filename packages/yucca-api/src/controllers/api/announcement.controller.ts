import { Controller, Get, Query } from '@nestjs/common';
import { ApiOkResponse } from '@nestjs/swagger';
import { AnnouncementListDto, AnnouncementListQueryDto } from 'src/dto/api/announcement.dto.js';
import { AuthDto } from 'src/dto/api/auth.dto.js';
import { Auth, AuthRoute } from 'src/middleware/auth.guard.js';
import { AnnouncementService } from 'src/services/api/announcement.service.js';

@Controller('/announcements')
export class AnnouncementController {
  constructor(private readonly announcements: AnnouncementService) {}

  @Get()
  @AuthRoute({ optional: true })
  @ApiOkResponse({ type: AnnouncementListDto })
  listAnnouncements(
    @Auth() auth: AuthDto | undefined,
    @Query() query: AnnouncementListQueryDto,
  ): Promise<AnnouncementListDto> {
    return this.announcements.list(auth, query);
  }
}
