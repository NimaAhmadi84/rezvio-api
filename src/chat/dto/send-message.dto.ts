import { IsString, MinLength, MaxLength } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

export class SendMessageDto {
  @ApiProperty({ description: 'متن پیام', minLength: 1, maxLength: 1000 })
  @IsString()
  @MinLength(1, { message: 'پیام نمی‌تواند خالی باشد' })
  @MaxLength(1000, { message: 'پیام نمی‌تواند بیش از ۱۰۰۰ کاراکتر باشد' })
  text!: string; // Added '!' for definite assignment
}