import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Put } from '@nestjs/common';
import { ApiOkResponse } from '@nestjs/swagger';
import { ZodSerializerDto } from 'nestjs-zod';
import { AuthDto } from 'src/dto/api/auth.dto.js';
import {
  BackupNotificationPreferencesUpdateDto,
  BackupNotificationSettingsDto,
} from 'src/dto/api/backupNotification.dto.js';
import { ApiTokenScope } from 'src/enum.js';
import { Auth, AuthRoute, RequireScope } from 'src/middleware/auth.guard.js';
import { BackupNotificationService } from 'src/services/api/backupNotification.service.js';

@Controller('/notifications/backups')
export class BackupNotificationController {
  constructor(private readonly notifications: BackupNotificationService) {}

  @Get()
  @AuthRoute()
  @RequireScope(ApiTokenScope.NotificationsRead)
  @ApiOkResponse({ type: BackupNotificationSettingsDto })
  @ZodSerializerDto(BackupNotificationSettingsDto)
  getBackupNotifications(@Auth() auth: AuthDto): Promise<BackupNotificationSettingsDto> {
    return this.notifications.getSettings(auth);
  }

  @Put('/defaults')
  @AuthRoute()
  @RequireScope(ApiTokenScope.NotificationsWrite)
  @ApiOkResponse({ type: BackupNotificationSettingsDto })
  @ZodSerializerDto(BackupNotificationSettingsDto)
  updateBackupNotificationDefaults(
    @Auth() auth: AuthDto,
    @Body() dto: BackupNotificationPreferencesUpdateDto,
  ): Promise<BackupNotificationSettingsDto> {
    return this.notifications.updateDefaults(auth, dto);
  }

  @Put('/connections/:connectionId')
  @AuthRoute()
  @RequireScope(ApiTokenScope.NotificationsWrite)
  @ApiOkResponse({ type: BackupNotificationSettingsDto })
  @ZodSerializerDto(BackupNotificationSettingsDto)
  updateConnectionBackupNotifications(
    @Auth() auth: AuthDto,
    @Param('connectionId', ParseUUIDPipe) connectionId: string,
    @Body() dto: BackupNotificationPreferencesUpdateDto,
  ): Promise<BackupNotificationSettingsDto> {
    return this.notifications.updateConnection(auth, connectionId, dto);
  }

  @Delete('/connections/:connectionId')
  @AuthRoute()
  @RequireScope(ApiTokenScope.NotificationsWrite)
  @ApiOkResponse({ type: BackupNotificationSettingsDto })
  @ZodSerializerDto(BackupNotificationSettingsDto)
  resetConnectionBackupNotifications(
    @Auth() auth: AuthDto,
    @Param('connectionId', ParseUUIDPipe) connectionId: string,
  ): Promise<BackupNotificationSettingsDto> {
    return this.notifications.resetConnection(auth, connectionId);
  }
}
