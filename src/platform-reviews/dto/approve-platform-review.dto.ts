import { IsOptional, IsString, MaxLength } from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';

export class ApprovePlatformReviewDto {
  @ApiPropertyOptional({
    description: 'پاسخ اختیاری ادمین به کاربر (تشکر/بازخورد) — حداکثر ۵۰۰ کاراکتر',
    example: 'ممنون از بازخورد مثبت شما! به خاطر شما ادامه می‌دهیم.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(500, { message: 'پاسخ ادمین نمی‌تواند بیش از ۵۰۰ کاراکتر باشد' })
  reply?: string;
}