import { IsString, MinLength, MaxLength } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

/**
 * RejectPlatformReviewDto — رد نظر با دلیل الزامی
 *
 * چرا دلیل الزامی است؟ طبق تصمیم صاحب پروژه، کاربر باید بفهمد مشکل
 * نظرش چه بوده تا اصلاحش کند. رد بدون دلیل = تجربهٔ کاربری بد.
 * حداقل ۱۰ کاراکتر تا ادمین نتواند «رد شد» خالی بفرستد.
 */
export class RejectPlatformReviewDto {
  @ApiProperty({
    description: 'دلیل رد (۱۰ تا ۵۰۰ کاراکتر) — به کاربر نمایش داده می‌شود',
    example: 'متن نظر شامل الفاظ نامناسب است. لطفاً با لحن محترمانه بازنویسی کنید.',
    minLength: 10,
    maxLength: 500,
  })
  @IsString({ message: 'دلیل رد باید رشته باشد' })
  @MinLength(10, { message: 'دلیل رد باید حداقل ۱۰ کاراکتر باشد' })
  @MaxLength(500, { message: 'دلیل رد نمی‌تواند بیش از ۵۰۰ کاراکتر باشد' })
  reason!: string;
}