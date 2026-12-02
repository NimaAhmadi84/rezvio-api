import { IsOptional, IsInt, IsString, IsIn, Min, Max } from 'class-validator';
import { Type } from 'class-transformer';
import { ApiPropertyOptional } from '@nestjs/swagger';

/**
 * QueryPlatformReviewsDto — لیست عمومی نظرات تأییدشده
 *
 * فقط APPROVED برمی‌گردد (در service اعمال می‌شود، نه اینجا).
 */
export class QueryPlatformReviewsDto {
  @ApiPropertyOptional({
    description: 'فیلتر بر اساس ستاره (۱ تا ۵)',
    minimum: 1,
    maximum: 5,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: 'فیلتر ستاره باید عدد صحیح باشد' })
  @Min(1, { message: 'حداقل ستاره ۱ است' })
  @Max(5, { message: 'حداکثر ستاره ۵ است' })
  rating?: number;

  @ApiPropertyOptional({
    description: 'مرتب‌سازی',
    enum: ['newest', 'oldest', 'highest', 'lowest'],
    default: 'newest',
  })
  @IsOptional()
  @IsIn(['newest', 'oldest', 'highest', 'lowest'], {
    message: 'مرتب‌سازی باید یکی از: newest, oldest, highest, lowest باشد',
  })
  sort?: 'newest' | 'oldest' | 'highest' | 'lowest';

  @ApiPropertyOptional({ description: 'جست‌وجو در متن نظر' })
  @IsOptional()
  @IsString()
  q?: string;

  @ApiPropertyOptional({ description: 'شماره صفحه', default: 1, minimum: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @ApiPropertyOptional({
    description: 'تعداد در صفحه (حداکثر ۵۰)',
    default: 10,
    minimum: 1,
    maximum: 50,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit?: number;
}