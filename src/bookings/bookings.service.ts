import {
  Injectable,
  NotFoundException,
  ForbiddenException,
  ConflictException,
  BadRequestException,
  Logger,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { NotificationType } from '@prisma/client';
import { sanitizeText } from '../common/utils/sanitize.util';
import { CreateBookingDto } from './dto/create-booking.dto';
import { UpdateBookingStatusDto } from './dto/update-booking-status.dto';
import { QueryBookingsDto } from './dto/query-bookings.dto';
import { CancelBookingDto } from './dto/cancel-booking.dto';
import { BatchUpdateStatusDto } from './dto/batch-update-status.dto';
import { BusinessesService } from '../businesses/businesses.service';
import { AvailabilityService } from '../availability/availability.service';
import { BookingStatus, PaymentMethod } from '@prisma/client';
import {
  parseTehranDateTime,
  getTehranParts,
  getTehranWallDayRange,
} from '../common/utils/tehran-time.util';

// ──── UTC Date Helpers (جلوگیری از timezone drift ایران) ────
const parseISOtoUTC = (iso: string): Date => {
  if (iso.includes('T')) {
    return new Date(iso);
  }
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d, 0, 0, 0, 0));
};

const toUTCISO = (d: Date): string => {
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
};

/**
 * قوانین تغییر وضعیت رزرو
 */
const STATUS_TRANSITIONS: Record<BookingStatus, BookingStatus[]> = {
  // Phase 24 fix: PENDING can also go directly to COMPLETED (past booking,
  // owner forgot to confirm) or NO_SHOW (customer didn't show up).
  // Time guards applied in updateStatus() enforce when each is allowed.
  [BookingStatus.PENDING]: [
    BookingStatus.CONFIRMED,
    BookingStatus.COMPLETED,
    BookingStatus.NO_SHOW,
    BookingStatus.CANCELLED,
  ],
  [BookingStatus.CONFIRMED]: [
    BookingStatus.COMPLETED,
    BookingStatus.NO_SHOW,
    BookingStatus.CANCELLED,
  ],
  [BookingStatus.COMPLETED]: [],
  [BookingStatus.CANCELLED]: [],
  [BookingStatus.NO_SHOW]: [],
};

// [IDEMPOTENCY] TTL for idempotency keys: 24 hours
const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;

@Injectable()
export class BookingsService {
  private readonly logger = new Logger(BookingsService.name);
  constructor(
    private readonly prisma: PrismaService,
    private readonly notificationsService: NotificationsService,
    private readonly businessesService: BusinessesService,
    private readonly availabilityService: AvailabilityService,
  ) {}

  /**
   * ساخت رزرو جدید با جلوگیری از double-booking + Idempotency
   */
  async create(userId: string, dto: CreateBookingDto) {
    // [IDEMPOTENCY] Check if this key was already processed
    const existingKey = await this.prisma.idempotencyKey.findUnique({
      where: { key: dto.idempotencyKey },
    });

    if (existingKey) {
      // Verify same user owns this key (prevent key collision across users)
      if (existingKey.userId !== userId) {
        throw new ForbiddenException('این کلید idempotency متعلق به شما نیست');
      }

      // Check TTL — expired keys should not be reused
      if (new Date() > existingKey.expiresAt) {
        throw new BadRequestException(
          'کلید idempotency منقضی شده است. لطفاً صفحه را رفرش کرده و مجدداً تلاش کنید',
        );
      }

      // Return cached response — exact same result as original request
      this.logger.log(
        `[IDEMPOTENCY] Returning cached response for key ${dto.idempotencyKey}`,
      );
      return existingKey.responseBody as object;
    }

    // 1. اعتبارسنجی business وجود داره
    const business = await this.prisma.business.findUnique({
      where: { id: dto.businessId },
    });

    if (!business) {
      throw new NotFoundException('کسب‌وکار یافت نشد');
    }

    // 2. اعتبارسنجی service متعلق به این business است
    const service = await this.prisma.service.findFirst({
      where: {
        id: dto.serviceId,
        businessId: dto.businessId,
      },
    });

    if (!service) {
      throw new NotFoundException('خدمت یافت نشد یا متعلق به این کسب‌وکار نیست');
    }

    // 3. اعتبارسنجی staff متعلق به این business است
    const staff = await this.prisma.staff.findFirst({
      where: {
        id: dto.staffId,
        businessId: dto.businessId,
      },
    });

    if (!staff) {
      throw new NotFoundException('کارمند یافت نشد یا متعلق به این کسب‌وکار نیست');
    }

    // 4. چک کردن رابطه M2M بین staff و service
    const staffService = await this.prisma.staffService.findUnique({
      where: {
        staffId_serviceId: {
          staffId: dto.staffId,
          serviceId: dto.serviceId,
        },
      },
    });

    if (!staffService) {
      throw new BadRequestException('این کارمند این خدمت را ارائه نمی‌دهد');
    }

    // 5. اعتبارسنجی تاریخ و زمان
    const startTime = parseTehranDateTime(dto.startTime);
    if (isNaN(startTime.getTime())) {
      throw new BadRequestException('تاریخ و ساعت نامعتبر است');
    }

    const now = new Date();
    if (startTime <= now) {
      throw new BadRequestException('زمان رزرو نمی‌تواند در گذشته باشد');
    }

    const endTime = new Date(
      startTime.getTime() + service.durationMinutes * 60 * 1000,
    );

    // 6. چک کردن ساعات کاری برای آن روز (روز هفته و ساعت‌ها Tehran)
    const startParts = getTehranParts(startTime);
    const endParts = getTehranParts(endTime);
    const iranDayOfWeek = startParts.dayOfWeek;

    const businessHour = await this.prisma.businessHour.findFirst({
      where: {
        businessId: dto.businessId,
        dayOfWeek: iranDayOfWeek,
      },
    });

    if (!businessHour) {
      throw new BadRequestException('این کسب‌وکار در این روز تعطیل است');
    }

    const slotStartMinutes = startParts.hour * 60 + startParts.minute;
    const slotEndMinutes = endParts.hour * 60 + endParts.minute;
    const openMinutes = this.timeToMinutes(businessHour.openTime);
    const closeMinutes = this.timeToMinutes(businessHour.closeTime);

    if (slotStartMinutes < openMinutes || slotEndMinutes > closeMinutes) {
      throw new BadRequestException(
        `ساعت رزرو باید بین ${businessHour.openTime} تا ${businessHour.closeTime} باشد`,
      );
    }

    // 7. چک کردن تعطیلات رسمی (پنجره = روز دیواری Tehran)
    const { start: wallStartOfDay, end: wallEndOfDay } =
      getTehranWallDayRange(startTime);

    const holiday = await this.prisma.holiday.findFirst({
      where: {
        businessId: dto.businessId,
        date: {
          gte: wallStartOfDay,
          lte: wallEndOfDay,
        },
      },
    });

    if (holiday) {
      throw new BadRequestException('این تاریخ تعطیل رسمی کسب‌وکار است');
    }

    // 8. چک غیبت‌های کارمند (هفتگی + موردی) — defense in depth
    const [weeklyBreaks, dateBreaks] = await Promise.all([
      this.prisma.staffBreak.findMany({
        where: { staffId: dto.staffId, dayOfWeek: iranDayOfWeek },
        select: { startTime: true, endTime: true },
      }),
      this.prisma.staffDateBreak.findMany({
        where: { staffId: dto.staffId, date: wallStartOfDay },
        select: { startTime: true, endTime: true },
      }),
    ]);

    const staffAbsences = [...weeklyBreaks, ...dateBreaks];

    if (staffAbsences.length > 0) {
      const overlapsAbsence = staffAbsences.some((brk) => {
        const brkStart = this.timeToMinutes(brk.startTime);
        const brkEnd = this.timeToMinutes(brk.endTime);
        return slotStartMinutes < brkEnd && slotEndMinutes > brkStart;
      });

      if (overlapsAbsence) {
        throw new BadRequestException(
          'این کارمند در زمان انتخاب‌شده حضور ندارد. لطفاً زمان دیگری را انتخاب کنید',
        );
      }
    }

    // 9. ایجاد رزرو در transaction + Idempotency atomic insert
    try {
      const result = await this.prisma.$transaction(
        async (tx) => {
          // [IDEMPOTENCY] Atomic check-and-set inside transaction
          // This prevents race condition where two identical requests
          // both pass the pre-check above simultaneously
          const existingInTx = await tx.idempotencyKey.findUnique({
            where: { key: dto.idempotencyKey },
          });

          if (existingInTx) {
            // Another concurrent request already claimed this key
            if (existingInTx.userId !== userId) {
              throw new ForbiddenException('این کلید idempotency متعلق به شما نیست');
            }
            // Return cached — will be handled after transaction
            return { cached: true, body: existingInTx.responseBody as object };
          }

          // Overlap check (existing logic)
          const overlappingBooking = await tx.booking.findFirst({
            where: {
              businessId: dto.businessId,
              staffId: dto.staffId,
              status: {
                not: BookingStatus.CANCELLED,
              },
              startTime: {
                lt: endTime,
              },
              endTime: {
                gt: startTime,
              },
            },
          });

          if (overlappingBooking) {
            throw new ConflictException({
              message: 'این زمان قبلاً رزرو شده است. لطفاً زمان دیگری را انتخاب کنید',
              code: 'BOOKING_OVERLAP',
            });
          }

          // Create the booking
          const booking = await tx.booking.create({
            data: {
              businessId: dto.businessId,
              customerId: userId,
              staffId: dto.staffId,
              serviceId: dto.serviceId,
              startTime,
              endTime,
              notes: dto.notes ? sanitizeText(dto.notes) : undefined,
              status: BookingStatus.PENDING,
              paymentMethod: dto.paymentMethod ?? PaymentMethod.IN_PERSON,
            },
          });

          // Fetch full booking with relations (same shape as findOne)
          const fullBooking = await tx.booking.findUnique({
            where: { id: booking.id },
            include: {
              business: {
                select: {
                  id: true,
                  name: true,
                  slug: true,
                  ownerId: true,
                },
              },
              customer: {
                select: {
                  id: true,
                  name: true,
                  email: true,
                },
              },
              service: {
                select: {
                  id: true,
                  name: true,
                  durationMinutes: true,
                  price: true,
                },
              },
              staff: {
                select: {
                  id: true,
                  name: true,
                },
              },
            },
          });

          // [IDEMPOTENCY] Store the successful response atomically
          await tx.idempotencyKey.create({
            data: {
              key: dto.idempotencyKey,
              userId,
              method: 'POST',
              path: '/bookings',
              statusCode: 201,
              responseBody: fullBooking as object,
              expiresAt: new Date(Date.now() + IDEMPOTENCY_TTL_MS),
            },
          });

          return { cached: false, body: fullBooking };
        },
        {
          timeout: 15000, // Increased from 10s to accommodate idempotency write
        },
      );

      if (result.cached) {
        this.logger.log(
          `[IDEMPOTENCY] Concurrent duplicate detected for key ${dto.idempotencyKey}`,
        );
        return result.body;
      }

      // ──── Phase 28A: Notification trigger (after commit, fail-safe) ────
      const createdBooking = result.body as any;
      if (createdBooking && createdBooking.business) {
        this.notificationsService.create(
          createdBooking.business.ownerId,
          NotificationType.BOOKING_CREATED,
          'رزرو جدید',
          `${createdBooking.customer?.name || 'یک مشتری'} برای خدمت «${createdBooking.service?.name || 'شما'}» نوبت رزرو کرد.`,
          { bookingId: createdBooking.id, businessId: createdBooking.businessId },
        ).catch(() => {}); // never break main flow
      }

      return result.body;
    } catch (error) {
      if (error instanceof ConflictException) {
        throw error;
      }
      if (error instanceof ForbiddenException) {
        throw error;
      }
      if (error instanceof BadRequestException) {
        throw error;
      }

      // [IDEMPOTENCY] Race condition resolution.
      //
      // Two parallel requests with the SAME idempotencyKey can both pass
      // the pre-check + in-tx findUnique under Read Committed isolation.
      // The DB then blocks the second one — but which constraint fires
      // first depends on ordering:
      //   - If the winner's idempotencyKey.create commits first → P2002/23505
      //     on idempotency_keys.key
      //   - If the winner's booking.create commits first → 23P01 on
      //     bookings_staff_no_overlap (exclusion constraint). This fires
      //     BEFORE we ever reach idempotencyKey.create, so the tx rolls
      //     back and we must refetch the winner's cached response here.
      //
      // In both cases, on refetch we find the winner's idempotencyKey row
      // (it's guaranteed committed by the time we see these errors) and
      // return its responseBody — giving the loser the exact same 201.
      const errObj = error as {
        code?: string;
        meta?: { target?: unknown; constraint?: string };
        message?: string;
      };
      const errCode = errObj?.code;
      const errMsgFull = errObj?.message ?? '';
      const isRaceCandidate =
        errCode === 'P2002' ||
        errCode === '23505' ||
        errCode === '23P01' ||
        errMsgFull.includes('idempotency_keys') ||
        errMsgFull.includes('bookings_staff_no_overlap');

      if (isRaceCandidate) {
        const cached = await this.prisma.idempotencyKey.findUnique({
          where: { key: dto.idempotencyKey },
        });
        if (cached && cached.userId === userId) {
          this.logger.log(
            `[IDEMPOTENCY] Race resolved (${errCode ?? 'msg-match'}) — returning cached response for key ${dto.idempotencyKey}`,
          );
          return cached.responseBody as object;
        }
        // No cached row with this key+user → this is a genuine slot overlap
        // (a different intent took the slot). Surface a proper 409.
        if (
          errCode === '23P01' ||
          errMsgFull.includes('bookings_staff_no_overlap')
        ) {
          throw new ConflictException({
            message:
              'این زمان قبلاً رزرو شده است. لطفاً زمان دیگری را انتخاب کنید',
            code: 'BOOKING_OVERLAP',
          });
        }
      }
      const errMsg = error instanceof Error ? error.message : String(error);
      const errStack = error instanceof Error ? error.stack : undefined;
      this.logger.error(
        `[BOOKING_CREATE] Failed for user ${userId}: ${errMsg}`,
        errStack,
      );
      throw new BadRequestException('خطا در ایجاد رزرو');
    }
  }

  /**
   * دریافت رزروهای خود کاربر (CUSTOMER)
   */
  /**
   * Self-Healing Logic:
   * Before returning bookings, fix any stale statuses in the database.
   * - PENDING + past startTime -> CANCELLED (Auto-expired)
   * - CONFIRMED + past endTime -> NO_SHOW (Missed appointment)
   * This runs on every read to ensure data consistency without a cron job.
   */
  private async sanitizeStaleBookings(userId: string) {
    const now = new Date();
    
    // 1. Fix Stale PENDING
    await this.prisma.booking.updateMany({
      where: {
        customerId: userId,
        status: 'PENDING',
        startTime: { lt: now },
      },
      data: {
        status: 'CANCELLED',
        cancellationReason: 'AUTO_EXPIRED: زمان تایید منقضی شد',
      },
    });

    // 2. Fix Stale CONFIRMED
    await this.prisma.booking.updateMany({
      where: {
        customerId: userId,
        status: 'CONFIRMED',
        endTime: { lt: now },
      },
      data: {
        status: 'NO_SHOW',
      },
    });
  }

  async findMyBookings(userId: string, view: 'upcoming' | 'history' | 'all' = 'upcoming') {
    // Run self-healing first (lightweight updateMany)
    await this.sanitizeStaleBookings(userId);

    const now = new Date();
    let whereClause: any = { customerId: userId };

    if (view === 'upcoming') {
      // Future bookings OR active pending/confirmed that haven't ended yet
      whereClause.OR = [
        { startTime: { gte: now } },
        { 
          status: { in: ['PENDING', 'CONFIRMED'] },
          endTime: { gte: now }
        }
      ];
    } else if (view === 'history') {
      // Past bookings OR completed/cancelled/no_show
      whereClause.OR = [
        { endTime: { lt: now } },
        { status: { in: ['COMPLETED', 'CANCELLED', 'NO_SHOW'] } }
      ];
    }

    // Determine sort order based on view
    // Upcoming: Soonest first (ASC)
    // History/All: Newest first (DESC)
    const sortOrder = view === 'upcoming' ? 'asc' : 'desc';

    return this.prisma.booking.findMany({
      where: whereClause,
      orderBy: { startTime: sortOrder },
      include: {
        business: {
          select: {
            id: true,
            name: true,
            slug: true,
            logoUrl: true,
          },
        },
        service: {
          select: {
            id: true,
            name: true,
            durationMinutes: true,
            price: true,
          },
        },
        staff: {
          select: {
            id: true,
            name: true,
          },
        },
      },
    });
  }

  /**
   * دریافت رزروهای کسب‌وکار با فیلتر + pagination + stats
   */
  async findBusinessBookings(
    businessId: string,
    userId: string,
    query?: QueryBookingsDto,
  ) {
    await this.businessesService.checkOwnership(businessId, userId);

    const now = new Date();
    const defaultFrom = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);

    const from = query?.from ? parseTehranDateTime(query.from) : defaultFrom;
    const to = query?.to
      ? getTehranWallDayRange(parseTehranDateTime(query.to)).end
      : now;

    const dayDiff = Math.ceil(
      (to.getTime() - from.getTime()) / (1000 * 60 * 60 * 24),
    );
    if (dayDiff > 31) {
      throw new BadRequestException(
        'بازه زمانی نمی‌تواند بیش از ۳۱ روز باشد (برای حفاظت از سرور)',
      );
    }
    if (dayDiff < 0) {
      throw new BadRequestException('تاریخ پایان باید بعد از تاریخ شروع باشد');
    }

    const statsWhere = {
      businessId,
      startTime: { gte: from, lte: to },
    };

    const [statusGroups, revenueResult] = await Promise.all([
      this.prisma.booking.groupBy({
        by: ['status'],
        where: statsWhere,
        _count: { _all: true },
      }),
      this.prisma.$queryRaw<[{ total: number | null }]>`
        SELECT COALESCE(SUM(s.price), 0) as total
        FROM bookings b
        JOIN services s ON b."serviceId" = s.id
        WHERE b."businessId" = ${businessId}
          AND b.status = 'COMPLETED'
          AND b."startTime" >= ${from}
          AND b."startTime" <= ${to}
      `,
    ]);

    const statusCounts = new Map(
      statusGroups.map((g) => [g.status, g._count._all]),
    );

    const stats = {
      pending: statusCounts.get(BookingStatus.PENDING) ?? 0,
      confirmed: statusCounts.get(BookingStatus.CONFIRMED) ?? 0,
      completed: statusCounts.get(BookingStatus.COMPLETED) ?? 0,
      cancelled: statusCounts.get(BookingStatus.CANCELLED) ?? 0,
      noShow: statusCounts.get(BookingStatus.NO_SHOW) ?? 0,
      totalRevenue: Number(revenueResult[0]?.total || 0),
    };

    const listWhere: any = {
      businessId,
      startTime: { gte: from, lte: to },
    };

    const validStatuses = [
      'PENDING',
      'CONFIRMED',
      'COMPLETED',
      'CANCELLED',
      'NO_SHOW',
    ];
    if (query?.status && validStatuses.includes(query.status)) {
      listWhere.status = query.status;
    }

    if (query?.q && query.q.trim()) {
      const q = query.q.trim();
      listWhere.OR = [
        { customer: { name: { contains: q, mode: 'insensitive' } } },
        { customer: { phone: { contains: q } } },
        { service: { name: { contains: q, mode: 'insensitive' } } },
        { staff: { name: { contains: q, mode: 'insensitive' } } },
      ];
    }

    const page = query?.page || 1;
    const limit = query?.limit || 20;
    const skip = (page - 1) * limit;

    const total = await this.prisma.booking.count({ where: listWhere });

    const items = await this.prisma.booking.findMany({
      where: listWhere,
      include: {
        customer: {
          select: {
            id: true,
            name: true,
            email: true,
            phone: true,
          },
        },
        service: {
          select: {
            id: true,
            name: true,
            durationMinutes: true,
            price: true,
          },
        },
        staff: {
          select: {
            id: true,
            name: true,
          },
        },
      },
      orderBy: { startTime: 'desc' },
      skip,
      take: limit,
    });

    const totalPages = Math.ceil(total / limit) || 1;
    const meta = {
      total,
      page,
      limit,
      totalPages,
      hasNext: page < totalPages,
      hasPrev: page > 1,
    };

    this.logger.debug(
      `📋 Business ${businessId} bookings: ${items.length}/${total} (page ${page}/${totalPages}) in ${dayDiff}-day range`,
    );

    return { items, meta, stats };
  }

  /**
   * دریافت جزئیات رزرو با ownership check.
   *
   * دسترسی:
   *   - CUSTOMER: فقط رزروهای خودش
   *   - OWNER: فقط رزروهای کسب‌وکارهای خودش
   *   - ADMIN: همه
   */
  async findOne(id: string, userId: string, userRole: string) {
    const booking = await this.prisma.booking.findUnique({
      where: { id },
      include: {
        business: {
          select: {
            id: true,
            name: true,
            slug: true,
            ownerId: true,
          },
        },
        customer: {
          select: {
            id: true,
            name: true,
            email: true,
          },
        },
        service: {
          select: {
            id: true,
            name: true,
            durationMinutes: true,
            price: true,
          },
        },
        staff: {
          select: {
            id: true,
            name: true,
          },
        },
      },
    });

    if (!booking) {
      throw new NotFoundException('رزرو یافت نشد');
    }

    const isCustomer = userRole === 'CUSTOMER';
    const isOwner = userRole === 'OWNER';
    const isAdmin = userRole === 'ADMIN';

    if (isCustomer && booking.customerId !== userId) {
      throw new ForbiddenException('شما مالک این رزرو نیستید');
    }
    if (isOwner && booking.business.ownerId !== userId) {
      throw new ForbiddenException('شما مالک این کسب‌وکار نیستید');
    }
    if (!isCustomer && !isOwner && !isAdmin) {
      throw new ForbiddenException('دسترسی غیرمجاز');
    }

    return booking;
  }

  /**
   * تغییر وضعیت رزرو
   */
  async updateStatus(
    id: string,
    userId: string,
    userRole: string,
    dto: UpdateBookingStatusDto,
  ) {
    const booking = await this.prisma.booking.findUnique({
      where: { id },
      include: {
        business: {
          select: {
            ownerId: true,
          },
        },
      },
    });

    if (!booking) {
      throw new NotFoundException('رزرو یافت نشد');
    }

    const isCustomer = userRole === 'CUSTOMER';
    const isOwner = userRole === 'OWNER';
    const isAdmin = userRole === 'ADMIN';

    if (isCustomer) {
      if (booking.customerId !== userId) {
        throw new ForbiddenException('شما مالک این رزرو نیستید');
      }
      if (dto.status !== BookingStatus.CANCELLED) {
        throw new ForbiddenException('شما فقط می‌توانید رزرو خود را لغو کنید');
      }
    } else if (isOwner) {
      if (booking.business.ownerId !== userId) {
        throw new ForbiddenException('شما مالک این کسب‌وکار نیستید');
      }
    } else if (!isAdmin) {
      throw new ForbiddenException('دسترسی غیرمجاز');
    }

    const allowedTransitions = STATUS_TRANSITIONS[booking.status];
    if (!allowedTransitions.includes(dto.status)) {
      throw new BadRequestException(
        `تغییر وضعیت از ${booking.status} به ${dto.status} مجاز نیست`,
      );
    }

    // ──── Phase 24 fix: Time guards (past booking sanity) ────
    const now = new Date();
    const isPast = booking.endTime < now; // کل بازه تمام شده
    const hasStarted = booking.startTime <= now; // شروع شده یا گذشته

    // PENDING → CONFIRMED: فقط اگر رزرو هنوز ongoing یا آینده باشد (grace period)
    if (
      booking.status === BookingStatus.PENDING &&
      dto.status === BookingStatus.CONFIRMED &&
      isPast
    ) {
      throw new BadRequestException(
        'این رزرو منقضی شده است. برای رزرو گذشته فقط «تکمیل‌شده»، «عدم‌حضور» یا «لغو» مجاز است.',
      );
    }

    // PENDING → COMPLETED: فقط اگر رزرو شروع شده باشد
    if (
      booking.status === BookingStatus.PENDING &&
      dto.status === BookingStatus.COMPLETED &&
      !hasStarted
    ) {
      throw new BadRequestException(
        'نمی‌توان رزروی را که هنوز شروع نشده، «تکمیل‌شده» ثبت کرد.',
      );
    }

    // هر → NO_SHOW: فقط اگر رزرو شروع شده باشد (نه آینده)
    if (dto.status === BookingStatus.NO_SHOW && !hasStarted) {
      throw new BadRequestException(
        '«عدم‌حضور» فقط برای رزروی که زمانش رسیده یا گذشته مجاز است.',
      );
    }

    // ──── Phase 24 fix: bookingsCount delta ────
    // "counted" = booking contributes to business.bookingsCount.
    // CONFIRMED و COMPLETED هر دو counted محسوب می‌شوند (کار انجام شده/در جریان).
    // PENDING / CANCELLED / NO_SHOW counted نیستند.
    const wasCounted = booking.status === BookingStatus.CONFIRMED;
    const willBeCounted =
      dto.status === BookingStatus.CONFIRMED ||
      dto.status === BookingStatus.COMPLETED;

    let bookingsCountDelta = 0;
    if (!wasCounted && willBeCounted) {
      bookingsCountDelta = 1;
      this.logger.log(
        `📈 Incrementing bookingsCount for business ${booking.businessId} (${booking.status} → ${dto.status})`,
      );
    } else if (wasCounted && !willBeCounted) {
      bookingsCountDelta = -1;
      this.logger.log(
        `📉 Decrementing bookingsCount for business ${booking.businessId} (${booking.status} → ${dto.status})`,
      );
    }

    const updatedBooking = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.booking.update({
        where: { id },
        data: { status: dto.status },
      });

      if (bookingsCountDelta !== 0) {
        await tx.business.update({
          where: { id: booking.businessId },
          data: {
            bookingsCount: {
              increment: bookingsCountDelta,
            },
          },
        });
      }

      return updated;
    });

    // ──── Phase 28A: Notification triggers for status change ────
    const status = dto.status;
    const bookingInfo = await this.prisma.booking.findUnique({
      where: { id },
      select: { customerId: true, business: { select: { ownerId: true } }, service: { select: { name: true } } },
    });

    if (bookingInfo) {
      const serviceName = bookingInfo.service?.name || 'رزرو';

      if (status === BookingStatus.CONFIRMED) {
        this.notificationsService.create(
          bookingInfo.customerId,
          NotificationType.BOOKING_CONFIRMED,
          'تأیید رزرو',
          `رزرو شما برای «${serviceName}» توسط کسب‌وکار تأیید شد.`,
          { bookingId: id },
        ).catch(() => {});
      } else if (status === BookingStatus.CANCELLED) {
        // به مشتری
        this.notificationsService.create(
          bookingInfo.customerId,
          NotificationType.BOOKING_CANCELLED,
          'لغو رزرو',
          `رزرو شما برای «${serviceName}» لغو شد.`,
          { bookingId: id },
        ).catch(() => {});
        // به صاحب کسب‌وکار
        this.notificationsService.create(
          bookingInfo.business.ownerId,
          NotificationType.BOOKING_CANCELLED,
          'لغو رزرو',
          `رزرو «${serviceName}» توسط مشتری لغو شد.`,
          { bookingId: id },
        ).catch(() => {});
      } else if (status === BookingStatus.COMPLETED) {
        this.notificationsService.create(
          bookingInfo.customerId,
          NotificationType.BOOKING_COMPLETED,
          'تکمیل رزرو',
          `رزرو شما برای «${serviceName}» با موفقیت انجام شد. ممنون از انتخاب شما.`,
          { bookingId: id },
        ).catch(() => {});
      } else if (status === BookingStatus.NO_SHOW) {
        this.notificationsService.create(
          bookingInfo.customerId,
          NotificationType.BOOKING_NO_SHOW,
          'عدم حضور',
          `متأسفانه شما در زمان رزرو شده برای «${serviceName}» حضور نداشتید.`,
          { bookingId: id },
        ).catch(() => {});
      }
    }

    return updatedBooking;
  }

  /**
   * لغو رزرو (DELETE)
   */
  async cancel(id: string, userId: string, userRole: string) {
    const booking = await this.prisma.booking.findUnique({
      where: { id },
      include: {
        business: {
          select: {
            ownerId: true,
          },
        },
      },
    });

    if (!booking) {
      throw new NotFoundException('رزرو یافت نشد');
    }

    const isCustomer = userRole === 'CUSTOMER';
    const isOwner = userRole === 'OWNER';
    const isAdmin = userRole === 'ADMIN';

    if (isCustomer) {
      if (booking.customerId !== userId) {
        throw new ForbiddenException('شما مالک این رزرو نیستید');
      }
      if (booking.status !== BookingStatus.PENDING) {
        throw new BadRequestException(
          'فقط رزروهای در انتظار تأیید قابل لغو هستند',
        );
      }
    } else if (isOwner) {
      if (booking.business.ownerId !== userId) {
        throw new ForbiddenException('شما مالک این کسب‌وکار نیستید');
      }
      if (booking.status === BookingStatus.COMPLETED) {
        throw new BadRequestException('رزروهای تکمیل شده قابل لغو نیستند');
      }
    } else if (!isAdmin) {
      throw new ForbiddenException('دسترسی غیرمجاز');
    }

    const wasConfirmed = booking.status === BookingStatus.CONFIRMED;
    const bookingsCountDelta = wasConfirmed ? -1 : 0;

    if (wasConfirmed) {
      this.logger.log(
        `📉 Decrementing bookingsCount for business ${booking.businessId} (CANCEL of CONFIRMED booking)`,
      );
    }

    const cancelledBooking = await this.prisma.$transaction(async (tx) => {
      const cancelled = await tx.booking.update({
        where: { id },
        data: { status: BookingStatus.CANCELLED },
      });

      if (bookingsCountDelta !== 0) {
        await tx.business.update({
          where: { id: booking.businessId },
          data: {
            bookingsCount: {
              increment: bookingsCountDelta,
            },
          },
        });
      }

      return cancelled;
    });

    // ──── Phase 28A: Notify owner of simple cancellation ────
    const bookingInfo = await this.prisma.booking.findUnique({
      where: { id },
      select: { business: { select: { ownerId: true } }, service: { select: { name: true } }, customer: { select: { name: true } } },
    });

    if (bookingInfo) {
      this.notificationsService.create(
        bookingInfo.business.ownerId,
        NotificationType.BOOKING_CANCELLED,
        'لغو رزرو',
        `رزرو «${bookingInfo.service?.name || ''}» توسط ${bookingInfo.customer?.name || 'مشتری'} لغو شد.`,
        { bookingId: id },
      ).catch(() => {});
    }

    return cancelledBooking;
  }

  /**
   * تبدیل string زمان (HH:MM) به دقیقه از شروع روز
   */
  private timeToMinutes(time: string): number {
    const [hours, minutes] = time.split(':').map(Number);
    return hours * 60 + minutes;
  }

  /**
   * لغو رزرو با علت (فقط CUSTOMER مالک رزرو)
   */
  async cancelWithReason(id: string, userId: string, dto: CancelBookingDto) {
    const booking = await this.prisma.booking.findUnique({
      where: { id },
      include: {
        business: { select: { id: true, ownerId: true } },
      },
    });

    if (!booking) {
      throw new NotFoundException('رزرو یافت نشد');
    }

    if (booking.customerId !== userId) {
      throw new ForbiddenException('شما مالک این رزرو نیستید');
    }

    const allowedStatuses: BookingStatus[] = [
      BookingStatus.PENDING,
      BookingStatus.CONFIRMED,
    ];
    if (!allowedStatuses.includes(booking.status)) {
      throw new BadRequestException(
        `رزرو با وضعیت «${booking.status}» قابل لغو نیست`,
      );
    }

    const sanitizedReason = sanitizeText(dto.reason);

    if (sanitizedReason.length < 10) {
      throw new BadRequestException(
        'علت لغو پس از پاک‌سازی کمتر از ۱۰ کاراکتر است',
      );
    }

    const wasConfirmed = booking.status === BookingStatus.CONFIRMED;
    const bookingsCountDelta = wasConfirmed ? -1 : 0;

    if (wasConfirmed) {
      this.logger.log(
        `📉 Decrementing bookingsCount for business ${booking.businessId} (CANCEL_WITH_REASON of CONFIRMED booking)`,
      );
    }

    const cancelledBooking = await this.prisma.$transaction(async (tx) => {
      const cancelled = await tx.booking.update({
        where: { id },
        data: {
          status: BookingStatus.CANCELLED,
          cancellationReason: sanitizedReason,
          cancelledAt: new Date(),
        },
      });

      if (bookingsCountDelta !== 0) {
        await tx.business.update({
          where: { id: booking.businessId },
          data: {
            bookingsCount: { increment: bookingsCountDelta },
          },
        });
      }

      return cancelled;
    });

    // ──── Phase 28A: Notify owner of cancellation with reason ────
    const bookingInfo = await this.prisma.booking.findUnique({
      where: { id },
      select: { business: { select: { ownerId: true } }, service: { select: { name: true } } },
    });

    if (bookingInfo) {
      this.notificationsService.create(
        bookingInfo.business.ownerId,
        NotificationType.BOOKING_CANCELLED,
        'لغو رزرو توسط مشتری',
        `رزرو «${bookingInfo.service?.name || ''}» توسط مشتری لغو شد. دلیل: ${sanitizedReason.substring(0, 50)}...`,
        { bookingId: id },
      ).catch(() => {});
    }

    return cancelledBooking;
  }

  /**
   * آمار درآمد تجمیعی OWNER در بازه زمانی
   */
  async getOwnerIncomeStats(userId: string, query?: { from?: string; to?: string }) {
    const businesses = await this.prisma.business.findMany({
      where: { ownerId: userId },
      select: { id: true, name: true },
    });

    if (businesses.length === 0) {
      return {
        revenue: 0,
        completed: 0,
        businesses: [],
      };
    }

    const businessIds = businesses.map((b) => b.id);

    const now = new Date();
    const defaultFrom = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);

    const from = query?.from ? parseTehranDateTime(query.from) : defaultFrom;
    const to = query?.to
      ? getTehranWallDayRange(parseTehranDateTime(query.to)).end
      : now;

    const dayDiff = Math.ceil(
      (to.getTime() - from.getTime()) / (1000 * 60 * 60 * 24),
    );
    if (dayDiff > 365) {
      throw new BadRequestException(
        'بازه زمانی نمی‌تواند بیش از ۳۶۵ روز باشد',
      );
    }
    if (dayDiff < 0) {
      throw new BadRequestException('تاریخ پایان باید بعد از تاریخ شروع باشد');
    }

    const perBusiness = await this.prisma.$queryRaw<
      Array<{
        businessId: string;
        completed: bigint;
        revenue: number | null;
      }>
    >`
      SELECT
        b."businessId",
        COUNT(*) as completed,
        COALESCE(SUM(s.price), 0) as revenue
      FROM bookings b
      JOIN services s ON b."serviceId" = s.id
      WHERE b."businessId" = ANY(${businessIds})
        AND b.status = 'COMPLETED'
        AND b."startTime" >= ${from}
        AND b."startTime" <= ${to}
      GROUP BY b."businessId"
    `;

    const perBusinessMap = new Map<string, { completed: number; revenue: number }>();
    for (const row of perBusiness) {
      perBusinessMap.set(row.businessId, {
        completed: Number(row.completed),
        revenue: Number(row.revenue ?? 0),
      });
    }

    const businessBreakdown = businesses.map((b) => {
      const stats = perBusinessMap.get(b.id) || { completed: 0, revenue: 0 };
      return {
        businessId: b.id,
        businessName: b.name,
        revenue: stats.revenue,
        completed: stats.completed,
      };
    });

    const totalRevenue = businessBreakdown.reduce((sum, b) => sum + b.revenue, 0);
    const totalCompleted = businessBreakdown.reduce((sum, b) => sum + b.completed, 0);

    this.logger.debug(
      `💰 Owner ${userId} income stats: ${totalCompleted} completed, ${totalRevenue} Toman in ${dayDiff}-day range`,
    );

    return {
      revenue: totalRevenue,
      completed: totalCompleted,
      businesses: businessBreakdown,
    };
  }

  /**
   * دریافت رزروهای پیش‌رو برای OWNER
   */
  async getUpcomingForOwner(userId: string, days = 7) {
    const businesses = await this.prisma.business.findMany({
      where: { ownerId: userId },
      select: { id: true },
    });

    if (businesses.length === 0) {
      return [];
    }

    const businessIds = businesses.map((b) => b.id);

    const now = new Date();
    const future = new Date(now.getTime() + days * 24 * 60 * 60 * 1000);

    const bookings = await this.prisma.booking.findMany({
      where: {
        businessId: { in: businessIds },
        startTime: {
          gte: now,
          lt: future,
        },
        status: {
          notIn: ['CANCELLED', 'NO_SHOW'],
        },
      },
      include: {
        customer: {
          select: {
            id: true,
            name: true,
            email: true,
            phone: true,
          },
        },
        service: {
          select: {
            id: true,
            name: true,
            durationMinutes: true,
            price: true,
          },
        },
        staff: {
          select: {
            id: true,
            name: true,
          },
        },
        business: {
          select: {
            id: true,
            name: true,
            slug: true,
            logoUrl: true,
          },
        },
      },
      orderBy: {
        startTime: 'asc',
      },
    });

    this.logger.debug(
      `📅 Upcoming bookings for user ${userId}: ${bookings.length} bookings in next ${days} days`,
    );

    return bookings;
  }

  /**
   * Batch update status برای چند رزرو همزمان (Owner/Admin only)
   */
  async batchUpdateStatus(
    userId: string,
    userRole: string,
    dto: BatchUpdateStatusDto,
  ) {
    const isOwner = userRole === 'OWNER';
    const isAdmin = userRole === 'ADMIN';

    if (!isOwner && !isAdmin) {
      throw new ForbiddenException('فقط صاحب کسب‌وکار یا مدیر می‌تواند وضعیت رزروها را تغییر دهد');
    }

    const bookings = await this.prisma.booking.findMany({
      where: { id: { in: dto.bookingIds } },
      include: {
        business: {
          select: { ownerId: true },
        },
      },
    });

    if (bookings.length !== dto.bookingIds.length) {
      const foundIds = new Set(bookings.map((b) => b.id));
      const missingIds = dto.bookingIds.filter((id) => !foundIds.has(id));
      throw new NotFoundException(`رزروهای یافت نشد: ${missingIds.join(', ')}`);
    }

    const errors: string[] = [];
    let totalBookingsCountDelta = 0;

    for (const booking of bookings) {
      if (isOwner && booking.business.ownerId !== userId) {
        errors.push(`رزرو ${booking.id}: شما مالک این کسب‌وکار نیستید`);
        continue;
      }

      const allowedTransitions = STATUS_TRANSITIONS[booking.status];
      if (!allowedTransitions.includes(dto.status as BookingStatus)) {
        errors.push(
          `رزرو ${booking.id}: تغییر وضعیت از ${booking.status} به ${dto.status} مجاز نیست`,
        );
        continue;
      }

      const wasConfirmed = booking.status === BookingStatus.CONFIRMED;
      const willBeConfirmed = dto.status === 'CONFIRMED';
      const willBeCancelled = dto.status === 'CANCELLED';

      if (!wasConfirmed && willBeConfirmed) {
        totalBookingsCountDelta += 1;
      } else if (wasConfirmed && willBeCancelled) {
        totalBookingsCountDelta -= 1;
      }
    }

    if (errors.length > 0) {
      throw new BadRequestException(errors.join('\n'));
    }

    return this.prisma.$transaction(async (tx) => {
      await tx.booking.updateMany({
        where: { id: { in: dto.bookingIds } },
        data: { status: dto.status as BookingStatus },
      });

      const updatedBookings = await tx.booking.findMany({
        where: { id: { in: dto.bookingIds } },
      });

      if (totalBookingsCountDelta !== 0) {
        const businessDeltas = new Map<string, number>();
        for (const booking of bookings) {
          const wasConfirmed = booking.status === BookingStatus.CONFIRMED;
          const willBeConfirmed = dto.status === 'CONFIRMED';
          const willBeCancelled = dto.status === 'CANCELLED';

          let delta = 0;
          if (!wasConfirmed && willBeConfirmed) delta = 1;
          else if (wasConfirmed && willBeCancelled) delta = -1;

          if (delta !== 0) {
            businessDeltas.set(
              booking.businessId,
              (businessDeltas.get(booking.businessId) || 0) + delta,
            );
          }
        }

        for (const [businessId, delta] of businessDeltas) {
          await tx.business.update({
            where: { id: businessId },
            data: {
              bookingsCount: { increment: delta },
            },
          });
        }

        this.logger.log(
          `📊 Batch update: ${updatedBookings.length} bookings → ${dto.status}, bookingsCount delta: ${totalBookingsCountDelta}`,
        );
      }

      // ──── Phase 28A: Notify customers of batch status change ────
      for (const b of updatedBookings) {
        const info = await this.prisma.booking.findUnique({
          where: { id: b.id },
          select: { customerId: true, service: { select: { name: true } } },
        });
        if (info) {
          const sName = info.service?.name || 'رزرو';
          if (dto.status === 'CONFIRMED') {
            this.notificationsService.create(info.customerId, NotificationType.BOOKING_CONFIRMED, 'تأیید رزرو', `رزرو شما برای «${sName}» تأیید شد.`, { bookingId: b.id }).catch(() => {});
          } else if (dto.status === 'CANCELLED') {
            this.notificationsService.create(info.customerId, NotificationType.BOOKING_CANCELLED, 'لغو رزرو', `رزرو شما برای «${sName}» لغو شد.`, { bookingId: b.id }).catch(() => {});
          } else if (dto.status === 'COMPLETED') {
            this.notificationsService.create(info.customerId, NotificationType.BOOKING_COMPLETED, 'تکمیل رزرو', `رزرو شما برای «${sName}» تکمیل شد.`, { bookingId: b.id }).catch(() => {});
          }
        }
      }

      return {
        updated: updatedBookings.length,
        status: dto.status,
        bookings: updatedBookings,
      };
    });
  }
}