import { IsInt, IsString, Min, Max, MinLength, MaxLength } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

/**
 * CreatePlatformReviewDto — ثبت نظر دربارهٔ خودِ پلتفرم رزویو
 *
 * ⚠️ متن حداقل ۱۰ کاراکتر (نه ۵ مثل BusinessReview) چون این نظر روی
 * صفحهٔ عمومی /reviews نمایش داده می‌شود و باید محتوای معنادار داشته باشد.
 */
export class CreatePlatformReviewDto {
  @ApiProperty({
    description: 'امتیاز از ۱ تا ۵',
    example: 5,
    minimum: 1,
    maximum: 5,
  })
  @IsInt({ message: 'امتیاز باید عدد صحیح باشد' })
  @Min(1, { message: 'حداقل امتیاز ۱ است' })
  @Max(5, { message: 'حداکثر امتیاز ۵ است' })
  rating!: number;

  @ApiProperty({
    description: 'متن نظر دربارهٔ رزویو (۱۰ تا ۱۰۰۰ کاراکتر)',
    example: 'سیستم نوبت‌دهی رزویو کار من را خیلی راحت کرد.',
    minLength: 10,
    maxLength: 1000,
  })
  @IsString({ message: 'متن نظر باید رشته باشد' })
  @MinLength(10, { message: 'متن نظر باید حداقل ۱۰ کاراکتر باشد' })
  @MaxLength(1000, { message: 'متن نظر نمی‌تواند بیش از ۱۰۰۰ کاراکتر باشد' })
  text!: string;
}