import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { StorageOfferClaimDto, StorageOfferMemberDto } from 'src/dto/storageOffer.dto.js';
import { InternalGuard } from 'src/middleware/internal.guard.js';
import { StorageOfferService } from 'src/services/storageOffer.service.js';

@Controller('/internal/discord/storage-offers')
@UseGuards(InternalGuard)
@ApiExcludeController()
export class DiscordStorageOfferController {
  constructor(private readonly offers: StorageOfferService) {}

  @Get('/:id')
  getAnnouncement(@Param('id', ParseUUIDPipe) id: string) {
    return this.offers.announcement(id);
  }

  @Post('/:id/preview')
  @HttpCode(HttpStatus.OK)
  preview(@Param('id', ParseUUIDPipe) id: string, @Body() member: StorageOfferMemberDto) {
    return this.offers.preview(id, member);
  }

  @Post('/:id/claim')
  @HttpCode(HttpStatus.OK)
  claim(@Param('id', ParseUUIDPipe) id: string, @Body() member: StorageOfferClaimDto) {
    return this.offers.claim(id, member);
  }
}
