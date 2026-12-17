import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse } from '@nestjs/swagger';
import {
  AnnouncementCreateRequestDto,
  AnnouncementListResponseDto,
  AnnouncementResponseDto,
  AnnouncementUpdateRequestDto,
} from 'src/dto/admin/announcement.dto.js';
import { AuthDto } from 'src/dto/auth.dto.js';
import { Auth, AuthRoute } from 'src/middleware/adminAuth.guard.js';
import { AnnouncementService } from 'src/services/admin/announcement.service.js';

@Controller('/announcements')
export class AnnouncementController {
  constructor(private readonly announcements: AnnouncementService) {}

  @Get()
  @AuthRoute()
  @ApiOkResponse({ type: AnnouncementListResponseDto })
  listAnnouncements(): Promise<AnnouncementListResponseDto> {
    return this.announcements.list();
  }

  @Post()
  @AuthRoute()
  @ApiCreatedResponse({ type: AnnouncementResponseDto })
  createAnnouncement(
    @Auth() auth: AuthDto,
    @Body() dto: AnnouncementCreateRequestDto,
  ): Promise<AnnouncementResponseDto> {
    return this.announcements.create(auth, dto);
  }

  @Get('/:id')
  @AuthRoute()
  @ApiOkResponse({ type: AnnouncementResponseDto })
  getAnnouncement(@Param('id', ParseUUIDPipe) id: string): Promise<AnnouncementResponseDto> {
    return this.announcements.get(id);
  }

  @Patch('/:id')
  @AuthRoute()
  @ApiOkResponse({ type: AnnouncementResponseDto })
  updateAnnouncement(
    @Auth() auth: AuthDto,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AnnouncementUpdateRequestDto,
  ): Promise<AnnouncementResponseDto> {
    return this.announcements.update(auth, id, dto);
  }

  @Delete('/:id')
  @AuthRoute()
  @HttpCode(HttpStatus.NO_CONTENT)
  deleteAnnouncement(@Auth() auth: AuthDto, @Param('id', ParseUUIDPipe) id: string): Promise<void> {
    return this.announcements.delete(auth, id);
  }
}
