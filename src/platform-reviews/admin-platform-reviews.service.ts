import {
  Injectable,
  NotFoundException,
  BadRequestException,
  Logger,
} from '@nestjs/common';
import { Prisma, PlatformReviewStatus, NotificationType } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { AdminActivityLogger } from '../admin/admin-activity-logger.service';
import { sanitizeText } from '../common/utils/sanitize.util';
import { QueryAdminPlatformReviewsDto } from './dto/query-admin-platform-reviews.dto';
import { RejectPlatformReviewDto } from './dto/reject-platform-review.dto';
import { HidePlatformReviewDto } from './dto/hide-platform-review.dto';
import type { AdminCtx } from '../support/admin-support.service';

/**
 * فیلدهای کامل نظر برای پنل moderation
 * (شامل اطلاعات کاربر، وضعیت، دلیل رد، تاریخ بررسی)
 */
const ADMIN_REVIEW_SELECT = {
  id: true,
  rating: true,
  text: true,
  roleAtSubmit: true,
  hasRealBooking: true,
  status: true,
  rejectionReason: true,
  adminReply: true,
  reviewedByAdminId: true,
  reviewedAt: true,
  createdAt: true,
  updatedAt: true,
  user: {
    select: {
      id: true,
      name: true,
      email: true,
      phone: true,
      role: true,
    },
  },
} as const;

/** ساخت meta استاندارد pagination */
function buildPaginationMeta(total: number, page: number, limit: number) {
  const totalPages = Math.ceil(total / limit);
  return {
    total,
    page,
    limit,
    totalPages,
    hasNext: page < totalPages,
    hasPrev: page > 1,
  };
}

// ═══════════════════════════════════════════════════════════════
// 🛡️ AdminPlatformReviewsService — Moderation Queue
// ═══════════════════════════════════════════════════════════════

@Injectable()
export class AdminPlatformReviewsService {
  private readonly logger = new Logger(AdminPlatformReviewsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly notificationsService: NotificationsService,
    private readonly activityLogger: AdminActivityLogger,
  ) {}

  /**
   * لیست نظرات برای صف moderation
   * پیش‌فرض: فقط PENDING (اگر status فیلتر نشود)
   */
  async list(query: QueryAdminPlatformReviewsDto) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const skip = (page - 1) * limit;

    const where: Prisma.PlatformReviewWhereInput = {};

    // پیش‌فرض: فقط PENDING مگر اینکه ادمین صریحاً فیلتر کند
    if (query.status) {
      where.status = query.status;
    } else {
      where.status = PlatformReviewStatus.PENDING;
    }

    if (query.rating) where.rating = query.rating;
    if (query.userId) where.userId = query.userId;
    if (query.q && query.q.trim()) {
      const q = query.q.trim();
      where.OR = [
        { text: { contains: q, mode: 'insensitive' } },
        { user: { name: { contains: q, mode: 'insensitive' } } },
        { user: { email: { contains: q, mode: 'insensitive' } } },
      ];
    }

    const [items, total] = await this.prisma.$transaction([
      this.prisma.platformReview.findMany({
        where,
        select: ADMIN_REVIEW_SELECT,
        orderBy: [{ status: 'asc' }, { createdAt: 'desc' }],
        skip,
        take: limit,
      }),
      this.prisma.platformReview.count({ where }),
    ]);

    return { items, meta: buildPaginationMeta(total, page, limit) };
  }

  /**
   * جزئیات یک نظر (برای صفحهٔ بررسی تکی)
   */
  async findOne(reviewId: string) {
    const review = await this.prisma.platformReview.findUnique({
      where: { id: reviewId },
      select: ADMIN_REVIEW_SELECT,
    });
    if (!review) {
      throw new NotFoundException('نظر یافت نشد');
    }
    return review;
  }

  /**
   * تأیید نظر → APPROVED + اعلان به نویسنده + audit log
   */
  async approve(
    reviewId: string,
    adminUserId: string,
    dto: { reply?: string },
    ctx: AdminCtx,
  ) {
    const review = await this.prisma.platformReview.findUnique({
      where: { id: reviewId },
      select: { id: true, userId: true, status: true, text: true },
    });
    if (!review) {
      throw new NotFoundException('نظر یافت نشد');
    }

    if (review.status === PlatformReviewStatus.APPROVED) {
      throw new BadRequestException('این نظر قبلاً تأیید شده است');
    }

    const admin = await this.getAdminProfile(adminUserId);

    const sanitizedReply = dto.reply ? sanitizeText(dto.reply) : null;

    const updated = await this.prisma.platformReview.update({
      where: { id: reviewId },
      data: {
        status: PlatformReviewStatus.APPROVED,
        reviewedByAdminId: admin.id,
        reviewedAt: new Date(),
        rejectionReason: null,
        adminReply: sanitizedReply,
      },
      select: ADMIN_REVIEW_SELECT,
    });

    // Audit log (fail-safe)
    await this.activityLogger.log({
      adminId: admin.id,
      action: 'review.approve',
      targetType: 'PlatformReview',
      targetId: reviewId,
      metadata: { from: review.status, to: 'APPROVED' },
      ipAddress: ctx.ip,
      userAgent: ctx.userAgent,
    });

    this.logger.log(
      `Admin ${admin.id} approved platform review ${reviewId}`,
    );

    // Notify author (fail-safe)
    const notifBody = sanitizedReply
      ? `نظر شما تأیید شد. پاسخ ادمین: ${sanitizedReply}`
      : 'نظر شما دربارهٔ رزویو تأیید و در صفحهٔ نظرات منتشر شد. از بازخوردتان سپاسگزاریم!';

    void this.notificationsService.create(
      review.userId,
      NotificationType.PLATFORM_REVIEW_APPROVED,
      'نظر شما منتشر شد',
      notifBody,
      { platformReviewId: reviewId },
    ).catch(() => {});

    return updated;
  }

  /**
   * رد نظر → REJECTED + دلیل الزامی + اعلان به نویسنده + audit log
   *
   * کاربر پس از دیدن دلیل، می‌تواند ویرایش و ارسال مجدد کند.
   */
  async reject(
    reviewId: string,
    adminUserId: string,
    dto: RejectPlatformReviewDto,
    ctx: AdminCtx,
  ) {
    const review = await this.prisma.platformReview.findUnique({
      where: { id: reviewId },
      select: { id: true, userId: true, status: true },
    });
    if (!review) {
      throw new NotFoundException('نظر یافت نشد');
    }

    if (review.status === PlatformReviewStatus.HIDDEN) {
      throw new BadRequestException(
        'این نظر مخفی شده است و قابل رد نیست',
      );
    }

    const sanitizedReason = sanitizeText(dto.reason);
    if (sanitizedReason.length < 5) {
      throw new BadRequestException(
        'دلیل رد پس از پاک‌سازی کمتر از ۵ کاراکتر است',
      );
    }

    const admin = await this.getAdminProfile(adminUserId);

    const updated = await this.prisma.platformReview.update({
      where: { id: reviewId },
      data: {
        status: PlatformReviewStatus.REJECTED,
        reviewedByAdminId: admin.id,
        reviewedAt: new Date(),
        rejectionReason: sanitizedReason,
      },
      select: ADMIN_REVIEW_SELECT,
    });

    // Audit log (fail-safe)
    await this.activityLogger.log({
      adminId: admin.id,
      action: 'review.reject',
      targetType: 'PlatformReview',
      targetId: reviewId,
      metadata: {
        from: review.status,
        to: 'REJECTED',
        reasonPreview:
          sanitizedReason.length > 100
            ? `${sanitizedReason.slice(0, 100)}…`
            : sanitizedReason,
      },
      ipAddress: ctx.ip,
      userAgent: ctx.userAgent,
    });

    this.logger.log(
      `Admin ${admin.id} rejected platform review ${reviewId}`,
    );

    // Notify author with reason (fail-safe)
    void this.notificationsService.create(
      review.userId,
      NotificationType.PLATFORM_REVIEW_REJECTED,
      'نظر شما تأیید نشد',
      `نظر شما دربارهٔ رزویو تأیید نشد. دلیل: ${sanitizedReason}. لطفاً متن را اصلاح و دوباره ارسال کنید.`,
      { platformReviewId: reviewId },
    ).catch(() => {});

    return updated;
  }

  /**
   * مخفی‌کردن نظر قبلاً منتشرشده → HIDDEN + دلیل + اعلان + audit log
   *
   * تفاوت با REJECT: این برای نظری است که APPROVED بوده و بعداً گزارش
   * تخلف رسیده. کاربر دیگر نمی‌تواند ویرایش کند (باید تیکت بزند).
   */
  async hide(
    reviewId: string,
    adminUserId: string,
    dto: HidePlatformReviewDto,
    ctx: AdminCtx,
  ) {
    const review = await this.prisma.platformReview.findUnique({
      where: { id: reviewId },
      select: { id: true, userId: true, status: true },
    });
    if (!review) {
      throw new NotFoundException('نظر یافت نشد');
    }

    if (review.status === PlatformReviewStatus.HIDDEN) {
      throw new BadRequestException('این نظر قبلاً مخفی شده است');
    }

    const sanitizedReason = sanitizeText(dto.reason);
    if (sanitizedReason.length < 10) {
      throw new BadRequestException(
        'دلیل مخفی‌سازی پس از پاک‌سازی کمتر از ۱۰ کاراکتر است',
      );
    }

    const admin = await this.getAdminProfile(adminUserId);

    const updated = await this.prisma.platformReview.update({
      where: { id: reviewId },
      data: {
        status: PlatformReviewStatus.HIDDEN,
        reviewedByAdminId: admin.id,
        reviewedAt: new Date(),
        rejectionReason: sanitizedReason,
      },
      select: ADMIN_REVIEW_SELECT,
    });

    // Audit log (fail-safe)
    await this.activityLogger.log({
      adminId: admin.id,
      action: 'review.hide',
      targetType: 'PlatformReview',
      targetId: reviewId,
      metadata: {
        from: review.status,
        to: 'HIDDEN',
        reasonPreview:
          sanitizedReason.length > 100
            ? `${sanitizedReason.slice(0, 100)}…`
            : sanitizedReason,
      },
      ipAddress: ctx.ip,
      userAgent: ctx.userAgent,
    });

    this.logger.log(
      `Admin ${admin.id} hid platform review ${reviewId}`,
    );

    // Notify author (fail-safe)
    void this.notificationsService.create(
      review.userId,
      NotificationType.PLATFORM_REVIEW_REJECTED,
      'نظر شما مخفی شد',
      `نظر شما دربارهٔ رزویو توسط تیم پشتیبانی مخفی شد. دلیل: ${sanitizedReason}. برای پیگیری، تیکت ثبت کنید.`,
      { platformReviewId: reviewId },
    ).catch(() => {});

    return updated;
  }

  /**
   * حذف دائمی نظر توسط ادمین (hard delete)
   *
   * چرا لازم است؟
   *   - moderation واقعی: محتوای متخلف باید کاملاً پاک شود، نه فقط مخفی
   *   - تست تکرارپذیر: ردیف‌های APPROVED/HIDDEN توسط کاربر قابل حذف نیستند
   *     و بدون این endpoint روی هم انباشته می‌شوند
   *
   * مجوز: review:moderate (در controller)
   * audit: action = 'review.delete' با snapshot وضعیت قبلی
   */
  async remove(reviewId: string, adminUserId: string, ctx: AdminCtx) {
    const review = await this.prisma.platformReview.findUnique({
      where: { id: reviewId },
      select: { id: true, userId: true, status: true, rating: true },
    });
    if (!review) {
      throw new NotFoundException('نظر یافت نشد');
    }

    const admin = await this.getAdminProfile(adminUserId);

    await this.prisma.platformReview.delete({ where: { id: reviewId } });

    await this.activityLogger.log({
      adminId: admin.id,
      action: 'review.delete',
      targetType: 'PlatformReview',
      targetId: reviewId,
      metadata: {
        previousStatus: review.status,
        rating: review.rating,
        authorUserId: review.userId,
      },
      ipAddress: ctx.ip,
      userAgent: ctx.userAgent,
    });

    this.logger.warn(
      `Admin ${admin.id} permanently deleted platform review ${reviewId} (was ${review.status})`,
    );

    return { message: 'نظر برای همیشه حذف شد' };
  }

  // ──── Private helpers ────

  /**
   * پروفایل ادمین را بر اساس User.id برمی‌گرداند
   * (adminId در audit = Admin.id، متفاوت از User.id)
   */
  private async getAdminProfile(adminUserId: string) {
    const admin = await this.prisma.admin.findUnique({
      where: { userId: adminUserId },
      select: {
        id: true,
        userId: true,
        isActive: true,
      },
    });
    if (!admin) {
      throw new BadRequestException('پروفایل ادمین یافت نشد');
    }
    if (!admin.isActive) {
      throw new BadRequestException('حساب ادمین غیرفعال است');
    }
    return admin;
  }
}