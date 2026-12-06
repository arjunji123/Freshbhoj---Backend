import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';

/** Consistent admin error messages. All go through the global exception filter. */
export const AdminBadRequest = {
  invalidSort: (field: string, allowed: string[]) =>
    new BadRequestException(`Cannot sort by "${field}". Allowed: ${allowed.join(', ')}`),
  invalidDateRange: () => new BadRequestException('"from" must be on or before "to"'),
  invalidField: (field: string, why: string) => new BadRequestException(`${field}: ${why}`),
  notAllowed: (what: string) => new BadRequestException(what),
  notFound: (entity: string, id?: string) =>
    new NotFoundException(id ? `${entity} ${id} not found` : `${entity} not found`),
  conflict: (msg: string) => new ConflictException(msg),
};
