import { Injectable, NotFoundException, ForbiddenException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { ChatStatus } from '@prisma/client';
import { SendMessageDto } from './dto/send-message.dto';

@Injectable()
export class ChatService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * دریافت یا ایجاد سشن فعال برای کاربر
   */
  async getOrCreateActiveSession(userId: string) {
    let session = await this.prisma.chatSession.findFirst({
      where: { userId, status: ChatStatus.ACTIVE },
      include: { messages: { orderBy: { createdAt: 'asc' } } },
    });

    if (!session) {
      session = await this.prisma.chatSession.create({
        data: { userId, status: ChatStatus.ACTIVE },
        include: { messages: true },
      });
    }

    return session;
  }

  /**
   * ارسال پیام توسط کاربر
   */
  async sendMessage(userId: string, dto: SendMessageDto) {
    const session = await this.getOrCreateActiveSession(userId);

    if (session.status !== ChatStatus.ACTIVE) {
      throw new ForbiddenException('این گفتگو بسته شده است');
    }

    const message = await this.prisma.chatMessage.create({
      data: {
        sessionId: session.id,
        senderId: userId,
        senderType: 'USER',
        text: dto.text,
      },
    });

    // Update session timestamp for sorting in admin list
    await this.prisma.chatSession.update({
      where: { id: session.id },
      data: { updatedAt: new Date() },
    });

    return message;
  }

  /**
   * دریافت پیام‌های یک سشن (برای کاربر)
   */
  async getMessages(userId: string) {
    const session = await this.getOrCreateActiveSession(userId);
    return session.messages;
  }

  /**
   * بستن سشن توسط کاربر
   */
  async closeSession(userId: string) {
    const session = await this.prisma.chatSession.findFirst({
      where: { userId, status: ChatStatus.ACTIVE },
    });

    if (!session) {
      throw new NotFoundException('گفتگوی فعالی یافت نشد');
    }

    return this.prisma.chatSession.update({
      where: { id: session.id },
      data: { status: ChatStatus.CLOSED, closedAt: new Date() },
    });
  }
}