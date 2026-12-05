import { Body, Controller, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Public } from '../../../common/decorators/public.decorator';
import { CartQuoteDto } from './cart-quote.dto';
import { CartQuoteService } from './cart-quote.service';

@ApiTags('Platform · Config')
@Public()
@Controller('cart')
export class CartQuoteController {
  constructor(private readonly quoteService: CartQuoteService) {}

  @Post('quote')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Public cart quote (no auth, nothing saved)',
    description: 'Takes items (+ optional coupon) and returns delivery fee, tax and total exactly as the server would charge them.',
  })
  async quote(@Body() dto: CartQuoteDto) {
    return { message: 'Quote ready', data: await this.quoteService.quote(dto) };
  }
}
