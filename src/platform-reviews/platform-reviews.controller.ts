import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Body,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiTags,
  ApiOperation,
  ApiResponse,
  ApiBearerAuth,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { AuthUserDto } from '../auth/dto/auth-response.dto';
import { PlatformReviewsService } from './platform-reviews.service';
import { CreatePlatformReviewDto } from './dto/create-platform-review.dto';
import { UpdatePlatformReviewDto } from './dto/update-platform-review.dto';
import { QueryPlatformReviewsDto } from './dto/query-platform-reviews.dto';

/**
 * PlatformReviewsController — Customer-facing endpoints
 *
 * ⚠️ Route ordering (#258): @Get() MUST come BEFORE @Get('summary') and
 * @Get('mine'), otherwise NestJS captures 'summary'/'mine' as :id param.
 * Since this controller has no :id routes, order is less critical, but
 * we keep list first for consistency with other controllers.
 *
 * Public endpoints (no auth): GET / , GET /summary
 * Authenticated endpoints: GET /mine, POST /, PATCH /mine, DELETE /mine
 */
@ApiTags('Platform Reviews')
@Controller('platform-reviews')
export class PlatformReviewsController {
  constructor(private readonly service: PlatformReviewsService) {}

  // ──── Public reads (no auth) ────

  @Get()
  @ApiOperation({
    summary: 'لیست عمومی نظرات تأییدشده دربارهٔ رزویو',
    description:
      'فقط نظرات APPROVED برمی‌گردند. فیلتر ستاره، جست‌وجو و مرتب‌سازی پشتیبانی می‌شود.',
  })
  @ApiResponse({ status: 200, description: 'لیست نظرات با pagination' })
  async list(@Query() dto: QueryPlatformReviewsDto) {
    return this.service.list(dto);
  }

  @Get('summary')
  @ApiOperation({
    summary: 'خلاصهٔ آماری صادقانه نظرات پلتفرم',
    description:
      'میانگین امتیاز فقط وقتی ≥۵ نظر تأییدشده وجود دارد برگردانده می‌شود. زیر این آستانه averageRating=null است.',
  })
  @ApiResponse({
    status: 200,
    description: 'totalApproved + averageRating (nullable) + distribution',
  })
  async summary() {
    return this.service.summary();
  }

  // ──── Own review (authenticated) ────

  @Get('mine')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'نظر خودم (هر وضعیتی)' })
  @ApiResponse({ status: 200, description: 'نظر یا null اگر ثبت نکرده‌اید' })
  async findMine(@CurrentUser() user: AuthUserDto) {
    return this.service.findMine(user.id);
  }

  @Post()
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @Throttle({ default: { limit: 3, ttl: 60000 } })
  @ApiOperation({
    summary: 'ثبت نظر جدید دربارهٔ رزویو',
    description:
      'نظر در وضعیت PENDING ثبت می‌شود و هرگز مستقیم منتشر نمی‌شود. ادمین باید تأیید کند.',
  })
  @ApiResponse({ status: 201, description: 'نظر ثبت شد (PENDING)' })
  @ApiResponse({ status: 409, description: 'قبلاً نظر ثبت کرده‌اید' })
  async create(
    @CurrentUser() user: AuthUserDto,
    @Body() dto: CreatePlatformReviewDto,
  ) {
    return this.service.create(user.id, dto);
  }

  @Patch('mine')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  @ApiOperation({
    summary: 'ویرایش نظر خودم',
    description:
      'پس از REJECTED، کاربر دلیل را می‌بیند و متن را اصلاح می‌کند. وضعیت به PENDING برمی‌گردد.',
  })
  @ApiResponse({ status: 200, description: 'نظر ویرایش شد → PENDING' })
  @ApiResponse({ status: 404, description: 'هنوز نظری ثبت نکرده‌اید' })
  async updateMine(
    @CurrentUser() user: AuthUserDto,
    @Body() dto: UpdatePlatformReviewDto,
  ) {
    return this.service.updateMine(user.id, dto);
  }

  @Delete('mine')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'حذف نظر خودم' })
  @ApiResponse({ status: 200, description: 'نظر حذف شد' })
  @ApiResponse({ status: 404, description: 'هنوز نظری ثبت نکرده‌اید' })
  async removeMine(@CurrentUser() user: AuthUserDto) {
    return this.service.removeMine(user.id);
  }
}