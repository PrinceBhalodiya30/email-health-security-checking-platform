import { Module } from '@nestjs/common';
import { RateLimitModule } from '../../infrastructure/rate-limit/rate-limit.module';
import { AuthModule } from '../auth/auth.module';
import { AdminService } from './application/admin.service';
import { AdminController } from './presentation/admin.controller';

@Module({
  imports: [AuthModule, RateLimitModule],
  controllers: [AdminController],
  providers: [AdminService],
})
export class AdminModule {}
