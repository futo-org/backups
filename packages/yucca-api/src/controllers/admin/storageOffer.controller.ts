import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Put } from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse } from '@nestjs/swagger';
import { AuthDto } from 'src/dto/auth.dto.js';
import {
  StorageOfferClaimsDto,
  StorageOfferCreateDto,
  StorageOfferDto,
  StorageOfferListDto,
  StorageOfferUpdateDto,
} from 'src/dto/storageOffer.dto.js';
import { Auth, AuthRoute } from 'src/middleware/adminAuth.guard.js';
import { StorageOfferService } from 'src/services/storageOffer.service.js';

@Controller('/billing/storage-offers')
export class StorageOfferController {
  constructor(private readonly offers: StorageOfferService) {}

  @Get()
  @AuthRoute()
  @ApiOkResponse({ type: StorageOfferListDto })
  listStorageOffers(): Promise<StorageOfferListDto> {
    return this.offers.list();
  }

  @Post()
  @AuthRoute()
  @ApiCreatedResponse({ type: StorageOfferDto })
  createStorageOffer(@Auth() auth: AuthDto, @Body() dto: StorageOfferCreateDto): Promise<StorageOfferDto> {
    return this.offers.create(auth.sub, dto);
  }

  @Put('/:id')
  @AuthRoute()
  @ApiOkResponse({ type: StorageOfferDto })
  updateStorageOffer(
    @Auth() auth: AuthDto,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: StorageOfferUpdateDto,
  ): Promise<StorageOfferDto> {
    return this.offers.update(auth.sub, id, dto);
  }

  @Get('/:id/claims')
  @AuthRoute()
  @ApiOkResponse({ type: StorageOfferClaimsDto })
  getStorageOfferClaims(@Param('id', ParseUUIDPipe) id: string): Promise<StorageOfferClaimsDto> {
    return this.offers.claims(id);
  }

  @Post('/:id/close')
  @AuthRoute()
  @HttpCode(HttpStatus.NO_CONTENT)
  closeStorageOffer(@Auth() auth: AuthDto, @Param('id', ParseUUIDPipe) id: string): Promise<void> {
    return this.offers.close(auth.sub, id);
  }
}
