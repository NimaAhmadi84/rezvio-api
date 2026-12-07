import { Module } from '@nestjs/common';
import { PlatformReviewsService } from './platform-reviews.service';
import { AdminPlatformReviewsService } from './admin-platform-reviews.service';
import { PlatformReviewsController } from './platform-reviews.controller';
import { AdminPlatformReviewsController } from './admin-platform-reviews.controller';
import { PrismaModule } from '../prisma/prisma.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { AdminModule } from '../admin/admin.module';

@Module({
  imports: [PrismaModule, NotificationsModule, AdminModule],
  controllers: [PlatformReviewsController, AdminPlatformReviewsController],
  providers: [PlatformReviewsService, AdminPlatformReviewsService],
})
export class PlatformReviewsModule {}