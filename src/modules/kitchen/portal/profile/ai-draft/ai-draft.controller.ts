import { Body, Controller, HttpCode, HttpStatus, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { KitchenAccount } from '@prisma/client';
import { KitchenAuthGuard } from '../../../../identity/kitchen-auth/guards/kitchen-auth.guard';
import { CurrentKitchenAccount } from '../../../../identity/kitchen-auth/decorators/current-kitchen.decorator';
import { KitchenScope } from '../../../../../common/decorators/kitchen-scope.decorator';
import { ApiEnvelopeError } from '../../../../../common/decorators/api-envelope.decorator';
import { KitchenAiDraftDto } from './ai-draft.dto';
import { KitchenAiDraftService } from './ai-draft.service';

@ApiTags('Kitchen · Profile')
@ApiBearerAuth('JWT-auth')
@UseGuards(KitchenAuthGuard)
@KitchenScope()
@Controller()
export class KitchenAiDraftController {
  constructor(private readonly service: KitchenAiDraftService) {}

  @Post(['partner/profile/ai-draft', 'partner/kitchen/ai-draft'])
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'AI-assisted draft of kitchen details (never saved)',
    description:
      'Returns a draft: `profile` can be sent unchanged to PATCH /partner/kitchen; each `operatingHours` item to PUT /partner/operating-hours/:dayOfWeek; each `menu[].meal` to POST /partner/menu after adding images, calories and proteinG (see POST /partner/menu/analyze). Falls back to a template draft when AI is unavailable. 10 drafts per kitchen per hour.',
  })
  @ApiEnvelopeError(429, 'Draft limit reached for this hour')
  async draft(@CurrentKitchenAccount() account: KitchenAccount, @Body() dto: KitchenAiDraftDto) {
    return { message: 'Draft ready', data: await this.service.generate(account.id, dto) };
  }
}
