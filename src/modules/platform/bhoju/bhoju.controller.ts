import { Body, Controller, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { ClientIp } from '../../../common/decorators/client-ip.decorator';
import { Public } from '../../../common/decorators/public.decorator';
import { BhojuChatDto } from './bhoju.dto';
import { BhojuService } from './bhoju.service';

@ApiTags('Platform · Bhoju')
@Public()
@Controller('bhoju')
export class BhojuController {
  constructor(private readonly bhoju: BhojuService) {}

  @Post('chat')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Chat with Bhoju, the FreshBhoj food buddy (no auth)',
    description: 'Never 5xx: falls back to a deterministic TEMPLATE reply when the AI is unavailable. 429 RATE_LIMITED at 10/min and 60/hour per IP.',
  })
  async chat(@Body() dto: BhojuChatDto, @ClientIp() ip: string) {
    return { message: 'Bhoju replied', data: await this.bhoju.chat(dto, ip) };
  }
}
