import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Body,
  Param,
  Query,
  UseGuards,
  ParseUUIDPipe,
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
  @ApiOperation({ summary: 'آخرین نظر من (سازگاری عقب‌رو)' })
  @ApiResponse({ status: 200, description: 'نظر یا null' })
  async findMine(@CurrentUser() user: AuthUserDto) {
    return this.service.findMine(user.id);
  }

  @Get('mine/list')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'لیست همهٔ نظرات من',
    description: 'جدیدترین اول. شامل وضعیت، دلیل رد و پاسخ ادمین.',
  })
  @ApiResponse({ status: 200, description: '{ items: MyPlatformReview[] }' })
  async listMine(@CurrentUser() user: AuthUserDto) {
    return this.service.listMine(user.id);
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

  @Patch('mine/:id')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  @ApiOperation({
    summary: 'ویرایش یک نظر مشخص',
    description:
      'فقط PENDING/REJECTED قابل ویرایش. APPROVED و HIDDEN قفل هستند. مالکیت در service چک می‌شود.',
  })
  @ApiResponse({ status: 200, description: 'نظر ویرایش شد → PENDING' })
  @ApiResponse({ status: 400, description: 'نظر قفل شده است' })
  @ApiResponse({ status: 404, description: 'نظر یافت نشد یا متعلق به شما نیست' })
  async updateById(
    @CurrentUser() user: AuthUserDto,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdatePlatformReviewDto,
  ) {
    return this.service.updateById(user.id, id, dto);
  }

  @Delete('mine/:id')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'حذف یک نظر مشخص',
    description: 'نظرات APPROVED قابل حذف نیستند. مالکیت در service چک می‌شود.',
  })
  @ApiResponse({ status: 200, description: 'نظر حذف شد' })
  @ApiResponse({ status: 400, description: 'نظر منتشرشده قابل حذف نیست' })
  @ApiResponse({ status: 404, description: 'نظر یافت نشد یا متعلق به شما نیست' })
  async removeById(
    @CurrentUser() user: AuthUserDto,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.service.removeById(user.id, id);
  }
}