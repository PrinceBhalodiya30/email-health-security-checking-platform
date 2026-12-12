import { Module } from '@nestjs/common';
import { DataExportService } from './application/data-export.service';
import { UsersService } from './application/users.service';
import { UsersController } from './presentation/users.controller';

@Module({
  controllers: [UsersController],
  providers: [UsersService, DataExportService],
})
export class UsersModule {}
