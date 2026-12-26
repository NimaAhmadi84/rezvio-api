import { Module } from '@nestjs/common';
import { ThrottlerModule, ThrottlerGuard } from '@nestjs/throttler';
import { CacheModule } from '@nestjs/cache-manager';
import { APP_GUARD } from '@nestjs/core';
import { ConfigModule } from '@nestjs/config';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { PrismaModule } from './prisma/prisma.module';
import { UsersModule } from './users/users.module';
import { AuthModule } from './auth/auth.module';
import { ProvincesModule } from './provinces/provinces.module';
import { BusinessesModule } from './businesses/businesses.module';
import { ServicesModule } from './services/services.module';
import { StaffModule } from './staff/staff.module';
import { AvailabilityModule } from './availability/availability.module';
import { StaffBreaksModule } from './staff-breaks/staff-breaks.module';
import { StaffDateBreaksModule } from './staff-date-breaks/staff-date-breaks.module';
import { SlotsModule } from './slots/slots.module';
import { BookingsModule } from './bookings/bookings.module';
import { EmailModule } from './email/email.module';
import { SmsModule } from './sms/sms.module';
import { CategoriesModule } from './categories/categories.module';
import { StatsModule } from './stats/stats.module';
import { OtpModule } from './otp/otp.module';
import { UploadModule } from './upload/upload.module';
import { BusinessImagesModule } from './business-images/business-images.module';
import { BusinessLikesModule } from './business-likes/business-likes.module';
import { BusinessReviewsModule } from './business-reviews/business-reviews.module';
import { validateEnv } from './config/env.validation';
import { AdminModule } from './admin/admin.module';
import { SupportModule } from './support/support.module';
import { NotificationsModule } from './notifications/notifications.module';
import { PlatformReviewsModule } from './platform-reviews/platform-reviews.module';
import { ChatModule } from './chat/chat.module';

@Module({
  imports: [
    ProvincesModule,
    UploadModule,
    BusinessImagesModule,
    CacheModule.register({
      isGlobal: true,
      ttl: 30000,
      max: 500,
    }),
    ThrottlerModule.forRoot({
      throttlers: [
        {
          name: 'default',
          ttl: 60000,
          limit: 100,
        },
      ],
      // [LOAD TEST] Bypass throttler when DISABLE_THROTTLER=true (dev/test only).
      // NEVER set this env var in production — see AI_HANDOFF §0.21.
      skipIf: () => process.env.DISABLE_THROTTLER === 'true',
    }),
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: '.env',
      validate: validateEnv,
    }),
    PrismaModule,
    UsersModule,
    AuthModule,
    BusinessesModule,
    ServicesModule,
    StaffModule,
    AvailabilityModule,
    StaffBreaksModule,
    StaffDateBreaksModule,
    SlotsModule,
    BookingsModule,
    EmailModule,
    SmsModule,
    OtpModule,
    CategoriesModule,
    StatsModule,
    BusinessLikesModule,
    BusinessReviewsModule,
    AdminModule,
    SupportModule,
    NotificationsModule,
    PlatformReviewsModule,
    ChatModule,
  ],
  controllers: [AppController],
  providers: [
    {
      provide: APP_GUARD,
      useClass: ThrottlerGuard,
    },
    AppService,
  ],
})
export class AppModule {}