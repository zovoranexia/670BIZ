import { Body, Controller, Get, Headers, HttpCode, Post, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { z } from 'zod';
import { clientIp, type AppRequest } from '../common/auth-context.js';
import { Public, Validate } from '../common/decorators.js';
import { badRequest } from '../common/errors.js';
import { CatalogService } from './catalog.service.js';
import { CheckoutService } from './checkout.service.js';
import { LicensesService } from './licenses.service.js';
import { checkoutBody, idempotencyKey, licenseCheckBody, quoteRequestBody } from './licensing.schemas.js';

/** Unauthenticated endpoints behind the marketing site and installed apps. Always throttled. */
@ApiTags('Licensing (public)')
@Controller('public')
export class PublicLicensingController {
  constructor(
    private readonly catalog: CatalogService,
    private readonly checkout: CheckoutService,
    private readonly licenses: LicensesService,
  ) {}

  @Public()
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Get('plans')
  plans() {
    return this.catalog.publicCatalog();
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('quote-requests')
  @Validate({ body: quoteRequestBody })
  quote(@Body() b: z.infer<typeof quoteRequestBody>) {
    return this.checkout.createQuoteRequest(b);
  }

  /** Checkout. Send an `Idempotency-Key` header so a retried request returns the same order. */
  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('orders')
  @Validate({ body: checkoutBody })
  order(@Body() b: z.infer<typeof checkoutBody>, @Headers('idempotency-key') key?: string) {
    if (key !== undefined && !idempotencyKey.safeParse(key).success) throw badRequest('INVALID_IDEMPOTENCY_KEY', 'Idempotency-Key must be 8-80 URL-safe characters');
    return this.checkout.checkout(b, key);
  }

  @Public()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Post('licenses/check')
  @HttpCode(200)
  @Validate({ body: licenseCheckBody })
  check(@Body() b: z.infer<typeof licenseCheckBody>, @Req() req: AppRequest) {
    return this.licenses.checkIn(b, clientIp(req));
  }
}
