import { Module } from '@nestjs/common';
import { ChatService } from './chat.service';
import { AdminChatService } from './admin-chat.service';
import { ChatController } from './chat.controller';
import { AdminChatController } from './admin-chat.controller';
import { PrismaModule } from '../prisma/prisma.module';
import { AdminModule } from '../admin/admin.module'; // For ActivityLogger

@Module({
  imports: [PrismaModule, AdminModule],
  controllers: [ChatController, AdminChatController],
  providers: [ChatService, AdminChatService],
  exports: [ChatService, AdminChatService],
})
export class ChatModule {}