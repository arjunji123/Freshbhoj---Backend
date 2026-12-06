import { Controller, Get, Header, Param } from '@nestjs/common';
import { PublicCache, CACHE_STATIC } from '../../../common/http/http-cache';
import { ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import { LegalService } from './legal.service';
import { LegalDocumentDto } from './dto/legal.response.dto';
import { Public } from '../../../common/decorators/public.decorator';
import { ApiEnvelope, ApiEnvelopeArray, ApiEnvelopeError } from '../../../common/decorators/api-envelope.decorator';

@ApiTags('Platform · Legal')
@PublicCache(CACHE_STATIC)
@Controller('legal')
export class LegalController {
  constructor(private readonly legal: LegalService) {}

  @Public()
  @Get()
  @ApiOperation({ summary: 'Every legal document (Terms, Privacy, Content Policy) with its sections' })
  @ApiEnvelopeArray(LegalDocumentDto)
  @Header('Cache-Control', 'public, max-age=60, stale-while-revalidate=300')
  async list() {
    return { message: 'Legal documents fetched', data: await this.legal.listPublic() };
  }

  @Public()
  @Get(':key')
  @ApiOperation({ summary: 'One legal document' })
  @ApiParam({ name: 'key', enum: ['terms', 'privacy', 'content', 'refund'] })
  @ApiEnvelope(LegalDocumentDto)
  @ApiEnvelopeError(404, 'Unknown document')
  @Header('Cache-Control', 'public, max-age=60, stale-while-revalidate=300')
  async getOne(@Param('key') key: string) {
    return { message: 'Legal document fetched', data: await this.legal.getPublic(key) };
  }
}
