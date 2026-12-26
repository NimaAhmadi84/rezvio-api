import { Controller, Get, Post, Body, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { AuthUserDto } from '../auth/dto/auth-response.dto';
import { ChatService } from './chat.service';
import { SendMessageDto } from './dto/send-message.dto';
import { Throttle } from '@nestjs/throttler';

@Controller('chat')
@UseGuards(JwtAuthGuard)
export class ChatController {
  constructor(private readonly chatService: ChatService) {}

  @Get()
  async getMyChat(@CurrentUser() user: AuthUserDto) {
    return this.chatService.getOrCreateActiveSession(user.id);
  }

  @Get('messages')
  async getMessages(@CurrentUser() user: AuthUserDto) {
    return this.chatService.getMessages(user.id);
  }

  @Post('send')
  @Throttle({ default: { limit: 10, ttl: 60000 } }) // 10 msg/min
  async sendMessage(@CurrentUser() user: AuthUserDto, @Body() dto: SendMessageDto) {
    return this.chatService.sendMessage(user.id, dto);
  }

  @Post('close')
  async closeChat(@CurrentUser() user: AuthUserDto) {
    return this.chatService.closeSession(user.id);
  }
}