import { Body, Controller, Headers, HttpCode, Get, Param, Patch, Post, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { z } from 'zod';
import type { AppRequest, AuthContext } from '../common/auth-context.js';
import { Audit, Ctx, Public, RequirePermission, Validate } from '../common/decorators.js';
import { badRequest } from '../common/errors.js';
import { idParam } from '../common/pagination.js';
import { GatewayService } from './gateway.service.js';

const providers = ['STRIPE', 'PAYPAL', 'BANK_TRANSFER', 'LOCAL_QR', 'E_WALLET', 'CASH'] as const;
const configBody = z.object({
  provider: z.enum(providers),
  displayName: z.string().trim().min(1).max(80),
  mode: z.enum(['TEST', 'LIVE']).default('TEST'),
  isActive: z.boolean().default(false),
  isDefault: z.boolean().optional(),
  credentials: z.record(z.string(), z.string().max(500)).optional(),
  settings: z.record(z.string(), z.unknown()).optional(),
  bankAccountId: z.string().nullable().optional(),
  supportedCurrencies: z.array(z.string().length(3)).optional(),
});
const configPatch = configBody.partial();
const confirmBody = z.object({ bankAccountId: z.string().optional(), reference: z.string().max(120).optional() });
const webhookParams = z.object({ provider: z.enum(providers), configId: z.string().min(1).max(40) });

@ApiTags('Payment gateways')
@Controller()
export class GatewayController {
  constructor(private readonly gateways: GatewayService) {}

  @Get('gateways')
  @RequirePermission('payment_gateway:read')
  list(@Ctx() ctx: AuthContext) {
    return this.gateways.listConfigs(ctx);
  }

  @Post('gateways')
  @RequirePermission('payment_gateway:manage')
  @Validate({ body: configBody })
  @Audit('gateway.create', 'PaymentGatewayConfig')
  create(@Ctx() ctx: AuthContext, @Body() b: z.infer<typeof configBody>) {
    return this.gateways.saveConfig(ctx, null, b);
  }

  @Patch('gateways/:id')
  @RequirePermission('payment_gateway:manage')
  @Validate({ params: idParam, body: configPatch })
  @Audit('gateway.update', 'PaymentGatewayConfig')
  update(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof configPatch>) {
    return this.gateways.saveConfig(ctx, id, b);
  }

  @Get('gateways/transactions/pending')
  @RequirePermission('payment:read')
  pending(@Ctx() ctx: AuthContext) {
    return this.gateways.pendingManual(ctx);
  }

  /** Staff confirm that a bank transfer / QR / e-wallet / cash payment arrived. */
  @Post('gateways/transactions/:id/confirm')
  @HttpCode(200)
  @RequirePermission('payment:create')
  @Validate({ params: idParam, body: confirmBody })
  @Audit('payment.confirm_manual', 'GatewayTransaction')
  confirm(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof confirmBody>) {
    return this.gateways.confirmManual(ctx, id, b);
  }

  /**
   * Provider webhook endpoint (public, signature-verified, rate-limit exempt so
   * provider retries are never throttled). Needs the RAW body for HMAC verification.
   */
  @Public()
  @SkipThrottle()
  @Post('webhooks/gateways/:provider/:configId')
  @HttpCode(200)
  @Validate({ params: webhookParams })
  async webhook(@Param('provider') provider: (typeof providers)[number], @Param('configId') configId: string, @Headers() headers: Record<string, string | string[] | undefined>, @Req() req: AppRequest) {
    if (!req.rawBody) throw badRequest('RAW_BODY_REQUIRED', 'Missing request body');
    return this.gateways.handleWebhook(provider, configId, req.rawBody, headers);
  }
}
