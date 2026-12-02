import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ConflictException,
  Logger,
} from '@nestjs/common';
import { Prisma, PlatformReviewStatus, NotificationType } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { sanitizeText } from '../common/utils/sanitize.util';
import { CreatePlatformReviewDto } from './dto/create-platform-review.dto';
import { UpdatePlatformReviewDto } from './dto/update-platform-review.dto';
import { QueryPlatformReviewsDto } from './dto/query-platform-reviews.dto';

// ═══════════════════════════════════════════════════════════════
// 🎯 Constants & Public Field Selections
// ═══════════════════════════════════════════════════════════════

/**
 * حداقل تعداد نظر تأییدشده برای نمایش میانگین.
 *
 * چرا؟ صداقت آماری. با ۱ یا ۲ نظر، «۵ از ۵» گمراه‌کننده است و
 * گوگل هم structured data با نمونهٔ کوچک/جعلی را نمی‌پذیرد.
 * زیر این آستانه، API مقدار null برمی‌گرداند و UI هیچ عددی نشان نمی‌دهد.
 */
export const MIN_REVIEWS_FOR_AVERAGE = 5;

/**
 * فیلدهای عمومی نظر — بدون userId کامل، بدون reviewedByAdminId.
 * نام فقط به‌صورت «نام کوچک» منتشر می‌شود (تصمیم صاحب پروژه).
 */
const PUBLIC_REVIEW_SELECT = {
  id: true,
  rating: true,
  text: true,
  roleAtSubmit: true,
  hasRealBooking: true,
  adminReply: true,
  createdAt: true,
  user: { select: { name: true } },
} as const;

/**
 * فیلدهای نظر خودم — شامل وضعیت و دلیل رد (برای اصلاح).
 */
const MINE_SELECT = {
  id: true,
  rating: true,
  text: true,
  status: true,
  rejectionReason: true,
  adminReply: true,
  roleAtSubmit: true,
  hasRealBooking: true,
  reviewedAt: true,
  createdAt: true,
  updatedAt: true,
} as const;

/** استخراج نام کوچک از نام کامل (حریم خصوصی) */
function firstName(fullName: string | null): string {
  if (!fullName) return 'کاربر رزویو';
  const trimmed = fullName.trim();
  if (!trimmed) return 'کاربر رزویو';
  return trimmed.split(/\s+/)[0];
}

/** ساخت meta استاندارد pagination (هم‌خوان با سایر ماژول‌ها) */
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
// ⭐ PlatformReviewsService — Customer-facing
// ═══════════════════════════════════════════════════════════════

@Injectable()
export class PlatformReviewsService {
  private readonly logger = new Logger(PlatformReviewsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly notificationsService: NotificationsService,
  ) {}

  // ──── Public reads ────

  /**
   * لیست عمومی نظرات — فقط APPROVED
   *
   * نظرات منفی هم نمایش داده می‌شوند (تصمیم صاحب پروژه):
   * صفحهٔ /reviews ویترین گزینشی نیست، آینهٔ واقعی تجربهٔ کاربران است.
   */
  async list(query: QueryPlatformReviewsDto) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 10;
    const skip = (page - 1) * limit;
    const sort = query.sort ?? 'newest';

    const where: Prisma.PlatformReviewWhereInput = {
      status: PlatformReviewStatus.APPROVED,
    };
    if (query.rating) where.rating = query.rating;
    if (query.q && query.q.trim()) {
      where.text = { contains: query.q.trim(), mode: 'insensitive' };
    }

    let orderBy: Prisma.PlatformReviewOrderByWithRelationInput[] = [
      { createdAt: 'desc' },
    ];
    if (sort === 'oldest') orderBy = [{ createdAt: 'asc' }];
    else if (sort === 'highest')
      orderBy = [{ rating: 'desc' }, { createdAt: 'desc' }];
    else if (sort === 'lowest')
      orderBy = [{ rating: 'asc' }, { createdAt: 'desc' }];

    const [rows, total] = await this.prisma.$transaction([
      this.prisma.platformReview.findMany({
        where,
        select: PUBLIC_REVIEW_SELECT,
        orderBy,
        skip,
        take: limit,
      }),
      this.prisma.platformReview.count({ where }),
    ]);

    const items = rows.map((r) => ({
      id: r.id,
      rating: r.rating,
      text: r.text,
      roleAtSubmit: r.roleAtSubmit,
      hasRealBooking: r.hasRealBooking,
      adminReply: r.adminReply,
      createdAt: r.createdAt,
      authorFirstName: firstName(r.user?.name ?? null),
    }));

    return { items, meta: buildPaginationMeta(total, page, limit) };
  }

  /**
   * خلاصهٔ آماری صادقانه — مستقل از pagination و فیلتر
   *
   * averageRating وقتی کمتر از MIN_REVIEWS_FOR_AVERAGE نظر تأییدشده
   * وجود دارد، null است. UI باید در این حالت هیچ عددی نشان ندهد.
   */
  async summary() {
    const grouped = await this.prisma.platformReview.groupBy({
      by: ['rating'],
      where: { status: PlatformReviewStatus.APPROVED },
      _count: { _all: true },
      orderBy: { rating: 'asc' },
    });

    // distribution[0] = تعداد ۵ ستاره ... distribution[4] = تعداد ۱ ستاره
    const distribution = [0, 0, 0, 0, 0];
    let total = 0;
    let sum = 0;

    for (const g of grouped) {
      const c = g._count as { _all?: number } | undefined;
      const count = typeof c === 'object' && c !== null ? (c._all ?? 0) : 0;
      total += count;
      sum += g.rating * count;
      if (g.rating >= 1 && g.rating <= 5) {
        distribution[5 - g.rating] += count;
      }
    }

    const averageRating =
      total >= MIN_REVIEWS_FOR_AVERAGE
        ? Number((sum / total).toFixed(2))
        : null;

    return {
      totalApproved: total,
      averageRating,
      minForAverage: MIN_REVIEWS_FOR_AVERAGE,
      distribution,
    };
  }

  // ──── Own review ────

  /**
   * نظر خودم (هر وضعیتی) — برای صفحهٔ /dashboard/feedback
   * اگر نظری ثبت نکرده باشد، null برمی‌گرداند (نه 404).
   */
  async findMine(userId: string) {
    const review = await this.prisma.platformReview.findUnique({
      where: { userId },
      select: MINE_SELECT,
    });
    return review;
  }

  /**
   * ثبت نظر جدید → PENDING (هرگز مستقیم منتشر نمی‌شود)
   *
   * hasRealBooking از روی رزروهای واقعی محاسبه می‌شود تا نشان
   * «کاربر تأییدشده» قابل جعل نباشد.
   */
  async create(userId: string, dto: CreatePlatformReviewDto) {
    const existing = await this.prisma.platformReview.findUnique({
      where: { userId },
      select: { id: true, status: true },
    });
    if (existing) {
      throw new ConflictException({
        message:
          'شما قبلاً نظر خود را ثبت کرده‌اید. برای تغییر، آن را ویرایش کنید.',
        code: 'PLATFORM_REVIEW_EXISTS',
      });
    }

    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, role: true },
    });
    if (!user) {
      throw new NotFoundException('کاربر یافت نشد');
    }

    const sanitized = sanitizeText(dto.text);
    if (sanitized.length < 10) {
      throw new BadRequestException(
        'متن نظر پس از پاک‌سازی کمتر از ۱۰ کاراکتر است',
      );
    }

    const hasRealBooking = await this.computeHasRealBooking(userId);

    const review = await this.prisma.platformReview.create({
      data: {
        userId,
        rating: dto.rating,
        text: sanitized,
        roleAtSubmit: user.role,
        hasRealBooking,
        status: PlatformReviewStatus.PENDING,
      },
      select: MINE_SELECT,
    });

    this.logger.log(`Platform review ${review.id} submitted by user ${userId}`);

    // ──── Notify moderators (fail-safe) ────
    void this.notifyModerators(review.id, sanitized);

    return review;
  }

  /**
   * ویرایش نظر خودم
   *
   * - PENDING: مجاز (هنوز بررسی نشده)
   * - REJECTED: مجاز → وضعیت به PENDING برمی‌گردد (تصمیم صاحب پروژه)
   * - APPROVED: مجاز → دوباره به PENDING می‌رود (باید بازبینی شود)
   * - HIDDEN: غیرمجاز (ادمین مخفی کرده — نیاز به تیکت پشتیبانی)
   */
  async updateMine(userId: string, dto: UpdatePlatformReviewDto) {
    const existing = await this.prisma.platformReview.findUnique({
      where: { userId },
      select: { id: true, status: true },
    });
    if (!existing) {
      throw new NotFoundException('شما هنوز نظری ثبت نکرده‌اید');
    }

    // ──── LOCK APPROVED REVIEWS ────
    // Once approved and published, the review is final.
    // User must delete it and submit a new one if they want to change it.
    if (existing.status === PlatformReviewStatus.APPROVED) {
      throw new BadRequestException(
        'این نظر تأیید و منتشر شده است. برای تغییر، ابتدا آن را حذف کنید و نظر جدیدی ثبت نمایید.',
      );
    }

    if (existing.status === PlatformReviewStatus.HIDDEN) {
      throw new BadRequestException(
        'این نظر توسط تیم پشتیبانی مخفی شده است. برای پیگیری، تیکت ثبت کنید.',
      );
    }

    const sanitized = sanitizeText(dto.text);
    if (sanitized.length < 10) {
      throw new BadRequestException(
        'متن نظر پس از پاک‌سازی کمتر از ۱۰ کاراکتر است',
      );
    }

    const hasRealBooking = await this.computeHasRealBooking(userId);

    const review = await this.prisma.platformReview.update({
      where: { userId },
      data: {
        rating: dto.rating,
        text: sanitized,
        hasRealBooking,
        status: PlatformReviewStatus.PENDING,
        rejectionReason: null,
        reviewedByAdminId: null,
        reviewedAt: null,
      },
      select: MINE_SELECT,
    });

    this.logger.log(
      `Platform review ${review.id} edited by user ${userId} → back to PENDING`,
    );

    void this.notifyModerators(review.id, sanitized);

    return review;
  }

  /**
   * حذف نظر خودم
   */
  async removeMine(userId: string) {
    const existing = await this.prisma.platformReview.findUnique({
      where: { userId },
      select: { id: true },
    });
    if (!existing) {
      throw new NotFoundException('شما هنوز نظری ثبت نکرده‌اید');
    }

    await this.prisma.platformReview.delete({ where: { userId } });
    this.logger.log(`Platform review ${existing.id} deleted by user ${userId}`);
    return { message: 'نظر شما حذف شد' };
  }

  // ──── Private helpers ────

  /**
   * آیا کاربر حداقل یک رزرو واقعی (CONFIRMED/COMPLETED) دارد؟
   * به‌عنوان مشتری یا صاحب کسب‌وکار.
   */
  private async computeHasRealBooking(userId: string): Promise<boolean> {
    const count = await this.prisma.booking.count({
      where: {
        status: { in: ['CONFIRMED', 'COMPLETED'] },
        OR: [{ customerId: userId }, { business: { ownerId: userId } }],
      },
    });
    return count > 0;
  }

  /**
   * اطلاع به ادمین‌های دارای مجوز review:moderate
   *
   * fail-safe: هرگز نباید ثبت نظر را بشکند.
   * ادمین‌های غیرفعال و نقش‌های بدون مجوز فیلتر می‌شوند.
   */
  private async notifyModerators(reviewId: string, text: string) {
    try {
      const moderators = await this.prisma.admin.findMany({
        where: {
          isActive: true,
          role: {
            permissions: {
              some: { permission: { code: 'review:moderate' } },
            },
          },
        },
        select: { userId: true },
      });

      const preview = text.length > 80 ? `${text.slice(0, 80)}…` : text;

      for (const mod of moderators) {
        await this.notificationsService.create(
          mod.userId,
          NotificationType.PLATFORM_REVIEW_SUBMITTED,
          'نظر جدید درباره رزویو',
          `یک کاربر نظر تازه‌ای ثبت کرده و در صف بررسی است: «${preview}»`,
          { platformReviewId: reviewId },
        );
      }
    } catch (err) {
      this.logger.error(
        `Failed to notify moderators for review ${reviewId}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }
}