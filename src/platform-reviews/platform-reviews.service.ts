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
 * سقف ضداسپم (Phase 29 — تصمیم صاحب پروژه: چند نظر مجاز، ولی با سقف)
 *
 * MAX_OPEN_REVIEWS: حداکثر نظر همزمان در صف بررسی (PENDING + REJECTED).
 *   جلوگیری از بمباران صف ادمین.
 * MAX_REVIEWS_PER_DAY: حداکثر ثبت در ۲۴ ساعت.
 */
export const MAX_OPEN_REVIEWS = 3;
export const MAX_REVIEWS_PER_DAY = 5;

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

  // ──── Own reviews (multiple per user) ────

  /**
   * لیست تمام نظرات کاربر — جدیدترین اول.
   * برای صفحهٔ /dashboard/feedback که هم نظرات قبلی را نشان می‌دهد
   * و هم فرم ثبت نظر جدید دارد.
   */
  async listMine(userId: string) {
    const items = await this.prisma.platformReview.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      select: MINE_SELECT,
    });
    return { items };
  }

  /**
   * آخرین نظر کاربر (سازگاری با UI فعلی).
   * اگر نظری ندارد، null برمی‌گرداند (نه 404).
   */
  async findMine(userId: string) {
    const review = await this.prisma.platformReview.findFirst({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      select: MINE_SELECT,
    });
    return review;
  }

  /**
   * ثبت نظر جدید → PENDING
   *
   * کاربر می‌تواند چند نظر بدهد، اما سقف ضداسپم داریم:
   *   - حداکثر MAX_PENDING_REVIEWS نظر در صف بررسی همزمان
   *   - حداکثر MAX_REVIEWS_PER_DAY نظر در ۲۴ ساعت
   *
   * hasRealBooking از روی رزروهای واقعی محاسبه می‌شود.
   */
  async create(userId: string, dto: CreatePlatformReviewDto) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, role: true },
    });
    if (!user) {
      throw new NotFoundException('کاربر یافت نشد');
    }

    // ──── Anti-spam cap #1: pending queue ────
    const pendingCount = await this.prisma.platformReview.count({
      where: {
        userId,
        status: {
          in: [PlatformReviewStatus.PENDING, PlatformReviewStatus.REJECTED],
        },
      },
    });
    if (pendingCount >= MAX_OPEN_REVIEWS) {
      throw new ConflictException({
        message: `شما ${MAX_OPEN_REVIEWS} نظر در صف بررسی دارید. تا بررسی آن‌ها صبر کنید یا یکی را حذف کنید.`,
        code: 'PLATFORM_REVIEW_QUEUE_FULL',
      });
    }

    // ──── Anti-spam cap #2: daily limit ────
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const dailyCount = await this.prisma.platformReview.count({
      where: { userId, createdAt: { gte: since } },
    });
    if (dailyCount >= MAX_REVIEWS_PER_DAY) {
      throw new ConflictException({
        message: `حداکثر ${MAX_REVIEWS_PER_DAY} نظر در ۲۴ ساعت می‌توانید ثبت کنید. فردا دوباره تلاش کنید.`,
        code: 'PLATFORM_REVIEW_DAILY_LIMIT',
      });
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
    void this.notifyModerators(review.id, sanitized);

    return review;
  }

  /**
   * ویرایش یک نظر مشخص با id
   *
   * مالکیت در service چک می‌شود (خط قرمز پروژه).
   *   - PENDING / REJECTED → مجاز، وضعیت به PENDING برمی‌گردد
   *   - APPROVED → قفل (نظر منتشرشده نهایی است؛ نظر جدید بدهید)
   *   - HIDDEN → قفل (نیاز به تیکت پشتیبانی)
   */
  async updateById(userId: string, reviewId: string, dto: UpdatePlatformReviewDto) {
    const existing = await this.prisma.platformReview.findUnique({
      where: { id: reviewId },
      select: { id: true, userId: true, status: true },
    });
    if (!existing) {
      throw new NotFoundException('نظر یافت نشد');
    }

    // ──── Ownership check (service layer — mandatory) ────
    if (existing.userId !== userId) {
      throw new NotFoundException('نظر یافت نشد');
    }

    if (existing.status === PlatformReviewStatus.APPROVED) {
      throw new BadRequestException(
        'این نظر تأیید و منتشر شده است و قابل ویرایش نیست. می‌توانید نظر جدیدی ثبت کنید.',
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
      where: { id: reviewId },
      data: {
        rating: dto.rating,
        text: sanitized,
        hasRealBooking,
        status: PlatformReviewStatus.PENDING,
        rejectionReason: null,
        adminReply: null,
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
   * حذف یک نظر مشخص با id
   *
   * مالکیت در service چک می‌شود.
   * نظرات APPROVED قابل حذف توسط کاربر نیستند (سابقهٔ عمومی).
   */
  async removeById(userId: string, reviewId: string) {
    const existing = await this.prisma.platformReview.findUnique({
      where: { id: reviewId },
      select: { id: true, userId: true, status: true },
    });
    if (!existing) {
      throw new NotFoundException('نظر یافت نشد');
    }

    // ──── Ownership check (service layer — mandatory) ────
    if (existing.userId !== userId) {
      throw new NotFoundException('نظر یافت نشد');
    }

    if (existing.status === PlatformReviewStatus.APPROVED) {
      throw new BadRequestException(
        'نظرات منتشرشده قابل حذف نیستند. برای حذف، تیکت پشتیبانی ثبت کنید.',
      );
    }

    await this.prisma.platformReview.delete({ where: { id: reviewId } });
    this.logger.log(`Platform review ${reviewId} deleted by user ${userId}`);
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