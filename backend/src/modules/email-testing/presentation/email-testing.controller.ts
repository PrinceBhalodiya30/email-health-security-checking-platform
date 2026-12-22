import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthenticatedContext } from '../../auth/domain/auth.types';
import {
  AuthGuard,
  CurrentUser,
} from '../../auth/presentation/guards/auth.guard';
import { CsrfGuard } from '../../auth/presentation/guards/csrf.guard';
import { EmailTestingService } from '../application/email-testing.service';
import {
  CreateEmailTestDto,
  ListEmailTestsQueryDto,
} from './dto/email-testing.dto';

@ApiTags('email-tests')
@Controller('workspaces/:workspaceId/email-tests')
@UseGuards(AuthGuard, CsrfGuard)
export class EmailTestingController {
  constructor(private readonly emailTesting: EmailTestingService) {}

  @Post()
  @HttpCode(201)
  @ApiOperation({
    summary:
      'Create a real email test session and generate a unique Postmark inbound test address',
  })
  create(
    @CurrentUser() ctx: AuthenticatedContext,
    @Param('workspaceId', new ParseUUIDPipe()) workspaceId: string,
    @Body() dto: CreateEmailTestDto,
  ) {
    return this.emailTesting.createTest(ctx.userId, workspaceId, dto);
  }

  @Get()
  @ApiOperation({ summary: 'List email tests for this workspace' })
  list(
    @CurrentUser() ctx: AuthenticatedContext,
    @Param('workspaceId', new ParseUUIDPipe()) workspaceId: string,
    @Query() query: ListEmailTestsQueryDto,
  ) {
    return this.emailTesting.listTests(ctx.userId, workspaceId, query);
  }

  @Get(':testId')
  @ApiOperation({ summary: 'Get email test details and analyzed headers' })
  get(
    @CurrentUser() ctx: AuthenticatedContext,
    @Param('workspaceId', new ParseUUIDPipe()) workspaceId: string,
    @Param('testId', new ParseUUIDPipe()) testId: string,
  ) {
    return this.emailTesting.getTest(ctx.userId, workspaceId, testId);
  }

  @Delete(':testId')
  @HttpCode(200)
  @ApiOperation({ summary: 'Delete an email test session and its headers' })
  remove(
    @CurrentUser() ctx: AuthenticatedContext,
    @Param('workspaceId', new ParseUUIDPipe()) workspaceId: string,
    @Param('testId', new ParseUUIDPipe()) testId: string,
  ) {
    return this.emailTesting.deleteTest(ctx.userId, workspaceId, testId);
  }
}
