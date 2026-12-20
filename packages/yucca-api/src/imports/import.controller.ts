import { Body, Controller, Get, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { AuthDto } from 'src/dto/api/auth.dto.js';
import { Auth, AuthRoute } from 'src/middleware/auth.guard.js';
import {
  ImportCredentialsDto,
  ImportIdDto,
  ImportPriceDto,
  ImportsDto,
  ImportSelectionDto,
  ScanSourceDto,
  StartImportDto,
} from './import.dto.js';
import { ImportService } from './import.service.js';

@ApiTags('imports')
@Controller('/imports')
export class ImportController {
  constructor(private imports: ImportService) {}
  @Get()
  @AuthRoute()
  @ApiOkResponse({ type: ImportsDto })
  async listImports(@Auth() auth: AuthDto) {
    return this.imports.list(await this.imports.account(auth));
  }
  @Post('scans')
  @AuthRoute()
  @ApiCreatedResponse({ type: ImportIdDto })
  async scanImportSource(@Auth() auth: AuthDto, @Body() input: ScanSourceDto) {
    return this.imports.scan(await this.imports.account(auth), input);
  }
  @Post(':id/quote')
  @AuthRoute()
  @ApiCreatedResponse({ type: ImportPriceDto })
  async quoteImport(@Auth() auth: AuthDto, @Param('id', ParseUUIDPipe) id: string, @Body() body: ImportSelectionDto) {
    return this.imports.quote(await this.imports.account(auth), id, body.selection);
  }
  @Post(':id/start')
  @AuthRoute()
  @ApiCreatedResponse({ type: ImportIdDto })
  async startImport(@Auth() auth: AuthDto, @Param('id', ParseUUIDPipe) id: string, @Body() body: StartImportDto) {
    return this.imports.start(await this.imports.account(auth), id, body.quoteId);
  }
  @Post(':id/credentials')
  @AuthRoute()
  @ApiCreatedResponse({ type: ImportIdDto })
  async reconnectImport(
    @Auth() auth: AuthDto,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: ImportCredentialsDto,
  ) {
    return this.imports.resume(await this.imports.account(auth), id, body);
  }
  @Post(':id/resume')
  @AuthRoute()
  @ApiCreatedResponse({ type: ImportIdDto })
  async resumeImport(@Auth() auth: AuthDto, @Param('id', ParseUUIDPipe) id: string) {
    return this.imports.resume(await this.imports.account(auth), id);
  }
  @Post('jobs/:id/cancel')
  @AuthRoute()
  @ApiCreatedResponse({ type: ImportIdDto })
  async cancelImportJob(@Auth() auth: AuthDto, @Param('id', ParseUUIDPipe) id: string) {
    return this.imports.cancel(await this.imports.account(auth), id);
  }
}
