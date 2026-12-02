import {
  IsOptional,
  IsInt,
  IsString,
  IsEnum,
  IsUUID,
  Min,
  Max,
} from 'class-validator';
import { Type } from 'class-transformer';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { PlatformReviewStatus } from '@prisma/client';

/**
 * QueryAdminPlatformReviewsDto — صف moderation برای ادمین
 *
 * پیش‌فرض status در service = PENDING (صف بررسی)، ولی ادمین می‌تواند
 * همهٔ وضعیت‌ها را ببیند.
 */
export class QueryAdminPlatformReviewsDto {
  @ApiPropertyOptional({
    description: 'فیلتر وضعیت (اگر خالی باشد همه)',
    enum: PlatformReviewStatus,
  })
  @IsOptional()
  @IsEnum(PlatformReviewStatus, { message: 'وضعیت نامعتبر است' })
  status?: PlatformReviewStatus;

  @ApiPropertyOptional({ description: 'فیلتر امتیاز', minimum: 1, maximum: 5 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(5)
  rating?: number;

  @ApiPropertyOptional({ description: 'جست‌وجو در متن یا نام/ایمیل کاربر' })
  @IsOptional()
  @IsString()
  q?: string;

  @ApiPropertyOptional({ description: 'فیلتر بر اساس شناسه کاربر' })
  @IsOptional()
  @IsUUID('4', { message: 'شناسه کاربر نامعتبر است' })
  userId?: string;

  @ApiPropertyOptional({ description: 'شماره صفحه', default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @ApiPropertyOptional({ description: 'تعداد در صفحه', default: 20, maximum: 50 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit?: number;
}