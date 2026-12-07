import {
  Controller,
  Get,
  Patch,
  Delete,
  Body,
  Param,
  Query,
  UseGuards,
  ParseUUIDPipe,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import {
  ApiTags,
  ApiOperation,
  ApiResponse,
  ApiBearerAuth,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { PermissionGuard } from '../admin/guards/permission.guard';
import { RequirePermissions } from '../admin/decorators/require-permissions.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { AuthUserDto } from '../auth/dto/auth-response.dto';
import { AdminPlatformReviewsService } from './admin-platform-reviews.service';
import { QueryAdminPlatformReviewsDto } from './dto/query-admin-platform-reviews.dto';
import { RejectPlatformReviewDto } from './dto/reject-platform-review.dto';
import { HidePlatformReviewDto } from './dto/hide-platform-review.dto';
import { ApprovePlatformReviewDto } from './dto/approve-platform-review.dto';
import type { AdminCtx } from '../support/admin-support.service';

/**
 * استخراج context (IP + UserAgent) از Express Request
 */
function extractCtx(req: Request): AdminCtx {
  return {
    ip: req.ip,
    userAgent: req.headers['user-agent'] as string | undefined,
  };
}

/**
 * AdminPlatformReviewsController — Moderation endpoints
 *
 * ⚠️ Route ordering (#258): @Get() MUST come BEFORE @Get(':id')
 *
 * All endpoints require JwtAuthGuard + PermissionGuard.
 * List/detail: review:view
 * Approve/reject/hide: review:moderate
 */
@ApiTags('Admin — Platform Reviews')
@Controller('admin/platform-reviews')
@UseGuards(JwtAuthGuard, PermissionGuard)
@ApiBearerAuth()
export class AdminPlatformReviewsController {
  constructor(private readonly service: AdminPlatformReviewsService) {}

  @Get()
  @RequirePermissions('review:view')
  @ApiOperation({
    summary: 'صف moderation نظرات پلتفرم',
    description:
      'لیست نظرات با فیلتر وضعیت/امتیاز/جست‌وجو. پیش‌فرض: فقط PENDING.',
  })
  @ApiResponse({ status: 200, description: 'لیست نظرات با pagination' })
  async list(@Query() dto: QueryAdminPlatformReviewsDto) {
    return this.service.list(dto);
  }

  @Get(':id')
  @RequirePermissions('review:view')
  @ApiOperation({ summary: 'جزئیات یک نظر برای بررسی' })
  @ApiResponse({ status: 200, description: 'جزئیات کامل نظر' })
  @ApiResponse({ status: 404, description: 'نظر یافت نشد' })
  async findOne(@Param('id', ParseUUIDPipe) id: string) {
    return this.service.findOne(id);
  }

  @Patch(':id/approve')
  @RequirePermissions('review:moderate')
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  @ApiOperation({
    summary: 'تأیید نظر → APPROVED',
    description: 'نظر در صفحهٔ /reviews منتشر می‌شود + اعلان به نویسنده.',
  })
  @ApiResponse({ status: 200, description: 'نظر تأیید شد' })
  @ApiResponse({ status: 400, description: 'قبلاً تأیید شده' })
  @ApiResponse({ status: 404, description: 'نظر یافت نشد' })
  async approve(
    @CurrentUser() user: AuthUserDto,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ApprovePlatformReviewDto,
    @Req() req: Request,
  ) {
    return this.service.approve(id, user.id, dto, extractCtx(req));
  }

  @Patch(':id/reject')
  @RequirePermissions('review:moderate')
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  @ApiOperation({
    summary: 'رد نظر → REJECTED + دلیل',
    description:
      'کاربر دلیل را می‌بیند و می‌تواند ویرایش و ارسال مجدد کند.',
  })
  @ApiResponse({ status: 200, description: 'نظر رد شد' })
  @ApiResponse({ status: 400, description: 'دلیل نامعتبر یا نظر مخفی' })
  @ApiResponse({ status: 404, description: 'نظر یافت نشد' })
  async reject(
    @CurrentUser() user: AuthUserDto,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RejectPlatformReviewDto,
    @Req() req: Request,
  ) {
    return this.service.reject(id, user.id, dto, extractCtx(req));
  }

  @Patch(':id/hide')
  @RequirePermissions('review:moderate')
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  @ApiOperation({
    summary: 'مخفی‌کردن نظر → HIDDEN',
    description:
      'برای نظرات قبلاً منتشرشده که گزارش تخلف رسیده. کاربر دیگر نمی‌تواند ویرایش کند.',
  })
  @ApiResponse({ status: 200, description: 'نظر مخفی شد' })
  @ApiResponse({ status: 400, description: 'قبلاً مخفی شده' })
  @ApiResponse({ status: 404, description: 'نظر یافت نشد' })
  async hide(
    @CurrentUser() user: AuthUserDto,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: HidePlatformReviewDto,
    @Req() req: Request,
  ) {
    return this.service.hide(id, user.id, dto, extractCtx(req));
  }

  @Delete(':id')
  @RequirePermissions('review:moderate')
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  @ApiOperation({
    summary: 'حذف دائمی نظر (hard delete)',
    description:
      'برای محتوای متخلف یا پاکسازی دادهٔ تست. برخلاف hide، رکورد کاملاً حذف می‌شود. در audit log ثبت می‌شود.',
  })
  @ApiResponse({ status: 200, description: 'نظر حذف شد' })
  @ApiResponse({ status: 404, description: 'نظر یافت نشد' })
  async remove(
    @CurrentUser() user: AuthUserDto,
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: Request,
  ) {
    return this.service.remove(id, user.id, extractCtx(req));
  }
}