import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { ChatStatus } from '@prisma/client';
import { SendMessageDto } from './dto/send-message.dto';
import { AdminActivityLogger } from '../admin/admin-activity-logger.service';

@Injectable()
export class AdminChatService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly activityLogger: AdminActivityLogger,
  ) {}

  /**
   * لیست همه سشن‌های فعال (برای ادمین)
   */
  async getActiveSessions() {
    return this.prisma.chatSession.findMany({
      where: { status: ChatStatus.ACTIVE },
      include: {
        user: { select: { id: true, name: true, email: true, phone: true } },
        _count: { select: { messages: true } },
      },
      orderBy: { updatedAt: 'desc' },
    });
  }

  /**
   * دریافت پیام‌های یک سشن خاص (برای ادمین)
   */
  async getSessionMessages(sessionId: string) {
    const session = await this.prisma.chatSession.findUnique({
      where: { id: sessionId },
      include: { messages: { orderBy: { createdAt: 'asc' } } },
    });

    if (!session) {
      throw new NotFoundException('گفتگو یافت نشد');
    }

    return session;
  }

  /**
   * ارسال پیام توسط ادمین
   */
  async adminSendMessage(sessionId: string, adminId: string, dto: SendMessageDto, ctx: any) {
    const session = await this.prisma.chatSession.findUnique({ where: { id: sessionId } });
    if (!session) throw new NotFoundException('گفتگو یافت نشد');

    const message = await this.prisma.chatMessage.create({
      data: {
        sessionId,
        senderId: adminId,
        senderType: 'ADMIN',
        text: dto.text,
      },
    });

    await this.prisma.chatSession.update({
      where: { id: sessionId },
      data: { updatedAt: new Date() },
    });

    await this.activityLogger.log({
      adminId,
      action: 'chat.reply',
      targetType: 'ChatSession',
      targetId: sessionId,
      metadata: { messagePreview: dto.text.substring(0, 50) },
      ipAddress: ctx.ip,
      userAgent: ctx.userAgent,
    });

    return message;
  }

  /**
   * بستن سشن توسط ادمین
   */
  async adminCloseSession(sessionId: string, adminId: string, ctx: any) {
    const session = await this.prisma.chatSession.update({
      where: { id: sessionId },
      data: { status: ChatStatus.CLOSED, closedAt: new Date() },
    });

    await this.activityLogger.log({
      adminId,
      action: 'chat.close',
      targetType: 'ChatSession',
      targetId: sessionId,
      ipAddress: ctx.ip,
      userAgent: ctx.userAgent,
    });

    return session;
  }
}