import { IsString, MinLength, MaxLength } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

/**
 * HidePlatformReviewDto — مخفی‌کردن نظر قبلاً منتشرشده
 *
 * تفاوت با REJECT: این برای نظری است که APPROVED شده و بعداً گزارش
 * تخلف رسیده. دلیل در audit log ثبت می‌شود و به کاربر اطلاع داده
 * می‌شود (اعلان PLATFORM_REVIEW_REJECTED).
 */
export class HidePlatformReviewDto {
  @ApiProperty({
    description: 'دلیل مخفی‌سازی (۱۰ تا ۵۰۰ کاراکتر)',
    minLength: 10,
    maxLength: 500,
  })
  @IsString({ message: 'دلیل باید رشته باشد' })
  @MinLength(10, { message: 'دلیل باید حداقل ۱۰ کاراکتر باشد' })
  @MaxLength(500, { message: 'دلیل نمی‌تواند بیش از ۵۰۰ کاراکتر باشد' })
  reason!: string;
}