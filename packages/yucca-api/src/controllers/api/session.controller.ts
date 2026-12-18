import { Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe } from '@nestjs/common';
import { ApiOkResponse } from '@nestjs/swagger';
import { ZodSerializerDto } from 'nestjs-zod';
import { AuthDto } from 'src/dto/api/auth.dto.js';
import { UserSessionListResponseDto, UserSessionRevokeOthersResponseDto } from 'src/dto/api/session.dto.js';
import { Auth, AuthRoute } from 'src/middleware/auth.guard.js';
import { SessionService } from 'src/services/api/session.service.js';

@Controller('/sessions')
export class SessionController {
  constructor(private readonly sessions: SessionService) {}

  @Get()
  @AuthRoute()
  @ApiOkResponse({ type: UserSessionListResponseDto })
  @ZodSerializerDto(UserSessionListResponseDto)
  listSessions(@Auth() auth: AuthDto): Promise<UserSessionListResponseDto> {
    return this.sessions.list(auth);
  }

  @Delete('/others')
  @AuthRoute()
  @ApiOkResponse({ type: UserSessionRevokeOthersResponseDto })
  revokeOtherWebSessions(@Auth() auth: AuthDto): Promise<UserSessionRevokeOthersResponseDto> {
    return this.sessions.revokeOtherWebSessions(auth);
  }

  @Delete('/:id')
  @AuthRoute()
  @HttpCode(HttpStatus.NO_CONTENT)
  revokeSession(@Auth() auth: AuthDto, @Param('id', ParseUUIDPipe) id: string): Promise<void> {
    return this.sessions.revoke(auth, id);
  }
}
