import { Transform } from 'class-transformer';
import { IsIn, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import { AdminBadRequest } from '../common';

/** `?flag=true|false` -> boolean | undefined (validated). */
export const BoolQuery = () =>
  // Read the raw query string: implicit conversion would turn "false" into true before this runs.
  Transform(({ obj, key }) => {
    const raw = obj[key];
    return raw === 'true' || raw === true ? true : raw === 'false' || raw === false ? false : raw;
  });

export class ConfirmQuery {
  @IsOptional() @IsIn(['true'], { message: 'confirm must be "true"' })
  confirm?: string;
}

export function requireConfirm(q: { confirm?: string }, what: string) {
  if (q.confirm !== 'true') throw AdminBadRequest.notAllowed(`Destructive action: pass ?confirm=true to delete ${what}`);
}

export class ReasonBody {
  @IsString() @MinLength(3) @MaxLength(300)
  reason: string;
}

export class HideBody {
  @IsIn([true, false], { message: 'hidden must be a boolean' })
  hidden: boolean;

  @IsOptional() @IsString() @MaxLength(300)
  reason?: string;
}

export const PAGE_UUID = /^[0-9a-fA-F-]{36}$/;
