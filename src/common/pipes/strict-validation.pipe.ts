import { ArgumentMetadata, BadRequestException, ValidationPipe } from '@nestjs/common';

/**
 * ValidationPipe that also refuses a JSON ARRAY where a DTO object is expected.
 * Stock class-transformer maps `[]` onto the DTO class and the "empty" result sails through whitelisting,
 * so handlers doing `data: { ...dto }` ended up passing a function-valued `constructor` key to Prisma (500).
 */
export class StrictValidationPipe extends ValidationPipe {
  async transform(value: any, metadata: ArgumentMetadata) {
    if (
      metadata.type === 'body' &&
      Array.isArray(value) &&
      metadata.metatype &&
      metadata.metatype !== Array &&
      metadata.metatype !== Object
    ) {
      throw new BadRequestException('Request body must be a JSON object');
    }
    return super.transform(value, metadata);
  }
}
