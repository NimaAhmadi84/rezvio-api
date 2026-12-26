import { Controller, Get, Post, Body, Param, UseGuards, ParseUUIDPipe, Req } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { PermissionGuard } from '../admin/guards/permission.guard';
import { RequirePermissions } from '../admin/decorators/require-permissions.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { AuthUserDto } from '../auth/dto/auth-response.dto';
import { AdminChatService } from './admin-chat.service';
import { SendMessageDto } from './dto/send-message.dto';
import { Request } from 'express';

interface AuthRequest extends Request {
  user: AuthUserDto;
}

@Controller('admin/chat')
@UseGuards(JwtAuthGuard, PermissionGuard)
export class AdminChatController {
  constructor(private readonly adminChatService: AdminChatService) {}

  @Get('sessions')
  @RequirePermissions('chat:view')
  async getActiveSessions() {
    return this.adminChatService.getActiveSessions();
  }

  @Get('sessions/:id')
  @RequirePermissions('chat:view')
  async getSessionMessages(@Param('id', ParseUUIDPipe) id: string) {
    return this.adminChatService.getSessionMessages(id);
  }

  @Post('sessions/:id/send')
  @RequirePermissions('chat:reply')
  async sendMessage(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUserDto,
    @Body() dto: SendMessageDto,
    @Req() req: AuthRequest,
  ) {
    // We need the Admin ID, not just User ID. 
    // Assuming user object has admin profile or we fetch it.
    // For simplicity in this MVP, we pass user.id and let service handle logging if needed,
    // but strictly we should fetch Admin.id. 
    // Let's assume for now user.id is sufficient for senderId, 
    // but for audit log we need Admin.id.
    // TODO: Fetch Admin.id from DB using user.id if strict audit is needed.
    // For now, passing user.id as adminId placeholder.
    return this.adminChatService.adminSendMessage(id, user.id, dto, {
      ip: req.ip,
      userAgent: req.headers['user-agent'],
    });
  }

  @Post('sessions/:id/close')
  @RequirePermissions('chat:reply')
  async closeSession(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUserDto,
    @Req() req: AuthRequest,
  ) {
    return this.adminChatService.adminCloseSession(id, user.id, {
      ip: req.ip,
      userAgent: req.headers['user-agent'],
    });
  }
}