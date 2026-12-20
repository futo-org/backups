import { ConnectionTypes } from '@common/server';
import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Query, Req, Res, Sse } from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse, ApiOperation, ApiQuery } from '@nestjs/swagger';
import { type Request, type Response } from 'express';
import { Duration } from 'luxon';
import { ZodValidationPipe } from 'nestjs-zod';
import { type Observable } from 'rxjs';
import {
  AuthDto,
  DeviceConnectionNameSchema,
  DeviceFlowEventDto,
  DeviceFlowIdentityPollRequestDto,
  DeviceFlowPollDto,
  DeviceFlowPollRequestDto,
  DeviceFlowStartDto,
} from 'src/dto/api/auth.dto.js';
import { TicketCreateRequestDto, TicketCreateResponseDto, TicketDto } from 'src/dto/api/ticket.dto.js';
import { ApiTokenScope, CookieName } from 'src/enum.js';
import { apiEnv } from 'src/env.api.js';
import { Auth, AuthRoute, RequireScope } from 'src/middleware/auth.guard.js';
import { AuthService, clientInfo } from 'src/services/api/auth.service.js';
import { isInAppPath } from 'src/utils/redirect.js';
import { requestIp } from 'src/utils/request.js';

@Controller('/auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Get()
  @AuthRoute()
  @RequireScope(ApiTokenScope.AccountRead)
  @ApiOkResponse({ type: AuthDto })
  getAuth(@Auth() auth: AuthDto) {
    return auth;
  }

  @Get('/logout')
  @AuthRoute()
  async logout(@Auth() auth: AuthDto, @Res() response: Response) {
    const url = await this.auth.logout(auth);
    response.clearCookie(CookieName.AccessToken);
    response.redirect(url?.href || '/');
  }

  @Get('/oidc/login')
  @ApiQuery({ name: 'code_challenge', type: String })
  @ApiQuery({ name: 'state', type: String })
  @ApiQuery({ name: 'invite_code', type: String, required: false })
  @ApiQuery({ name: 'discord_invite', type: String, required: false, description: 'Discord beta-invite token' })
  @ApiQuery({ name: 'family_invite', type: String, required: false, description: 'Family invite token' })
  @ApiQuery({ name: 'redirect', type: String, required: false, description: 'In-app path to land on after login' })
  async oidcAuthorize(
    @Query('code_challenge') codeChallenge: string,
    @Query('state') state: string,
    @Query('invite_code') inviteCode: string | undefined,
    @Query('discord_invite') discordInvite: string | undefined,
    @Query('family_invite') familyInvite: string | undefined,
    @Query('redirect') redirect: string | undefined,
    @Res({ passthrough: true }) response: Response,
  ) {
    const { redirectTo, state: newState, codeVerifier } = await this.auth.oidcAuthorize(codeChallenge, state);

    response.cookie(CookieName.OidcState, newState);
    response.cookie(CookieName.OidcCodeVerifier, codeVerifier);

    if (inviteCode) {
      response.cookie(CookieName.InviteCode, inviteCode, {
        httpOnly: true,
        sameSite: 'lax',
        maxAge: Duration.fromObject({ minutes: 10 }).toMillis(),
      });
    }

    if (discordInvite) {
      response.cookie(CookieName.DiscordInvite, discordInvite, {
        httpOnly: true,
        sameSite: 'lax',
        maxAge: Duration.fromObject({ minutes: 10 }).toMillis(),
      });
    }

    if (familyInvite) {
      response.cookie(CookieName.FamilyInvite, familyInvite, {
        httpOnly: true,
        sameSite: 'lax',
        maxAge: Duration.fromObject({ minutes: 10 }).toMillis(),
      });
    }

    if (redirect && isInAppPath(redirect)) {
      response.cookie(CookieName.RedirectPath, redirect, {
        httpOnly: true,
        sameSite: 'lax',
        maxAge: Duration.fromObject({ minutes: 10 }).toMillis(),
      });
    }

    response.redirect(redirectTo);
  }

  @Get('/oidc/callback')
  async oidcCallback(@Req() request: Request, @Res() response: Response) {
    let result: { accessToken: string; redirectTo: string };
    try {
      result = await this.auth.oidcCallback(request, clientInfo(request.headers, requestIp(request)));
    } catch (error) {
      response.clearCookie(CookieName.OidcState);
      response.clearCookie(CookieName.OidcCodeVerifier);
      response.clearCookie(CookieName.InviteCode);
      response.clearCookie(CookieName.DiscordInvite);
      response.clearCookie(CookieName.FamilyInvite);
      response.clearCookie(CookieName.RedirectPath);
      throw error;
    }

    const { accessToken, redirectTo } = result;

    response.clearCookie(CookieName.OidcState);
    response.clearCookie(CookieName.OidcCodeVerifier);
    response.clearCookie(CookieName.InviteCode);
    response.clearCookie(CookieName.DiscordInvite);
    response.clearCookie(CookieName.FamilyInvite);
    response.clearCookie(CookieName.RedirectPath);

    response.cookie(CookieName.AccessToken, accessToken, {
      path: '/',
      sameSite: 'lax',
      httpOnly: true,
      secure: request.protocol === 'https',
      maxAge: Duration.fromObject({ days: 7 }).toMillis(),
    });

    response.redirect(redirectTo);
  }

  @Post('/oidc/device/authorize')
  @ApiCreatedResponse({ type: DeviceFlowStartDto })
  oidcDeviceAuthorize(): Promise<DeviceFlowStartDto> {
    return this.auth.oidcDeviceAuthorize();
  }

  @Post('/oidc/device/token')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: DeviceFlowPollDto })
  oidcDeviceToken(@Body() dto: DeviceFlowPollRequestDto, @Req() request: Request): Promise<DeviceFlowPollDto> {
    return this.auth.oidcDeviceToken(dto, clientInfo(request.headers, requestIp(request)));
  }

  @Post('/oidc/device/identity/token')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: DeviceFlowPollDto })
  oidcDeviceIdentity(@Body() dto: DeviceFlowIdentityPollRequestDto): Promise<DeviceFlowPollDto> {
    return this.auth.oidcDeviceIdentity(dto);
  }

  @Sse('/oidc/device/identity')
  @ApiOperation({
    deprecated: true,
    description: 'Use POST /auth/oidc/device/authorize and /auth/oidc/device/identity/token',
  })
  @ApiOkResponse({ type: DeviceFlowEventDto })
  oidcDeviceFlowIdentity(): Observable<MessageEvent> {
    return this.auth.oidcDeviceFlowIdentityObservable();
  }

  @Sse('/oidc/device')
  @ApiOperation({ deprecated: true, description: 'Use POST /auth/oidc/device/authorize and /auth/oidc/device/token' })
  @ApiOkResponse({ type: DeviceFlowEventDto })
  @ApiQuery({ name: 'connection_type', type: String, required: false, description: ConnectionTypes.join(' | ') })
  @ApiQuery({ name: 'connection_name', type: String, required: false, description: 'Instance name, e.g. a hostname' })
  oidcDeviceFlow(
    @Query('connection_type') connectionType?: string,
    @Query('connection_name', new ZodValidationPipe(DeviceConnectionNameSchema.optional())) connectionName?: string,
  ): Observable<MessageEvent> {
    return this.auth.oidcDeviceFlowObservable(connectionType, connectionName);
  }

  @Post('/ticket')
  @AuthRoute()
  @ApiCreatedResponse({ type: TicketCreateResponseDto })
  async createTicket(@Auth() auth: AuthDto, @Body() dto: TicketCreateRequestDto): Promise<TicketCreateResponseDto> {
    return await this.auth.createTicket(auth, dto);
  }

  @Get('/ticket/callback')
  async ticketCallback(@Req() request: Request, @Res() response: Response) {
    const { token, redirectTo } = await this.auth.ticketCallback(request);

    response.clearCookie(CookieName.TicketId);
    response.cookie(CookieName.TicketToken, token, {
      sameSite: 'lax',
      httpOnly: true,
      secure: request.protocol === 'https',
      maxAge: apiEnv.TICKET_TTL.toMillis(),
    });

    response.redirect(redirectTo);
  }

  @Get('/ticket/:id')
  @ApiOkResponse({ type: TicketDto })
  getTicket(@Param('id') ticketId: string, @Req() request: Request): Promise<TicketDto> {
    return this.auth.getTicket(ticketId, request.headers);
  }
}
