import { IsInt, IsString, Min, Max, MinLength, MaxLength } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

/**
 * UpdatePlatformReviewDto — ویرایش نظر خودم
 *
 * کاربرد اصلی: پس از REJECTED، کاربر دلیل رد را می‌بیند، متن را اصلاح
 * می‌کند و دوباره می‌فرستد → وضعیت به PENDING برمی‌گردد.
 *
 * هر دو فیلد الزامی هستند (ویرایش کامل، نه partial) تا کاربر نتواند
 * فقط امتیاز را عوض کند و متن ردشده باقی بماند.
 */
export class UpdatePlatformReviewDto {
  @ApiProperty({
    description: 'امتیاز جدید از ۱ تا ۵',
    example: 4,
    minimum: 1,
    maximum: 5,
  })
  @IsInt({ message: 'امتیاز باید عدد صحیح باشد' })
  @Min(1, { message: 'حداقل امتیاز ۱ است' })
  @Max(5, { message: 'حداکثر امتیاز ۵ است' })
  rating!: number;

  @ApiProperty({
    description: 'متن اصلاح‌شده (۱۰ تا ۱۰۰۰ کاراکتر)',
    minLength: 10,
    maxLength: 1000,
  })
  @IsString({ message: 'متن نظر باید رشته باشد' })
  @MinLength(10, { message: 'متن نظر باید حداقل ۱۰ کاراکتر باشد' })
  @MaxLength(1000, { message: 'متن نظر نمی‌تواند بیش از ۱۰۰۰ کاراکتر باشد' })
  text!: string;
}