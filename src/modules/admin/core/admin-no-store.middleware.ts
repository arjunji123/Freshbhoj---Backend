import { Injectable, NestMiddleware } from '@nestjs/common';

/** Admin responses (incl. errors) must never be cached by browsers/proxies. */
@Injectable()
export class AdminNoStoreMiddleware implements NestMiddleware {
  use(_req: any, res: any, next: () => void) {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Pragma', 'no-cache');
    next();
  }
}
