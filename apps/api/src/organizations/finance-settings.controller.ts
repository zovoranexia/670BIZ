import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { z } from 'zod';
import type { AuthContext } from '../common/auth-context.js';
import { Audit, Ctx, RequirePermission, Validate } from '../common/decorators.js';
import { idParam } from '../common/pagination.js';
import { FinanceSettingsService } from './finance-settings.service.js';
import { exchangeRateCreate, exchangeRateQuery, numberingParams, numberingPatch, taxRateCreate, taxRatePatch } from './finance-settings.schemas.js';

@ApiTags('Settings: taxes, currencies, numbering')
@Controller()
export class FinanceSettingsController {
  constructor(private readonly svc: FinanceSettingsService) {}

  // ------------------------------------------------------------------ tax rates
  @Get('tax-rates')
  @RequirePermission('tax_rate:read')
  listTaxRates(@Ctx() ctx: AuthContext) {
    return this.svc.listTaxRates(ctx);
  }

  @Post('tax-rates')
  @RequirePermission('tax_rate:manage')
  @Validate({ body: taxRateCreate })
  @Audit('tax_rate.create', 'TaxRate')
  createTaxRate(@Ctx() ctx: AuthContext, @Body() b: z.infer<typeof taxRateCreate>) {
    return this.svc.createTaxRate(ctx, b);
  }

  @Patch('tax-rates/:id')
  @RequirePermission('tax_rate:manage')
  @Validate({ params: idParam, body: taxRatePatch })
  @Audit('tax_rate.update', 'TaxRate')
  updateTaxRate(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof taxRatePatch>) {
    return this.svc.updateTaxRate(ctx, id, b);
  }

  @Delete('tax-rates/:id')
  @HttpCode(204)
  @RequirePermission('tax_rate:manage')
  @Validate({ params: idParam })
  @Audit('tax_rate.delete', 'TaxRate')
  async removeTaxRate(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    await this.svc.removeTaxRate(ctx, id);
  }

  // ------------------------------------------------------------------ currencies & exchange rates
  @Get('currencies')
  @RequirePermission('currency:read')
  currencies(@Ctx() ctx: AuthContext) {
    return this.svc.listCurrencies(ctx);
  }

  @Get('exchange-rates')
  @RequirePermission('currency:read')
  @Validate({ query: exchangeRateQuery })
  exchangeRates(@Ctx() ctx: AuthContext, @Query() q: z.infer<typeof exchangeRateQuery>) {
    return this.svc.listExchangeRates(ctx, q);
  }

  @Post('exchange-rates')
  @RequirePermission('currency:manage')
  @Validate({ body: exchangeRateCreate })
  @Audit('exchange_rate.create', 'ExchangeRate')
  createExchangeRate(@Ctx() ctx: AuthContext, @Body() b: z.infer<typeof exchangeRateCreate>) {
    return this.svc.createExchangeRate(ctx, b);
  }

  @Delete('exchange-rates/:id')
  @HttpCode(204)
  @RequirePermission('currency:manage')
  @Validate({ params: idParam })
  @Audit('exchange_rate.delete', 'ExchangeRate')
  async removeExchangeRate(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    await this.svc.removeExchangeRate(ctx, id);
  }

  // ------------------------------------------------------------------ document numbering
  @Get('numbering')
  @RequirePermission('setting:read')
  numbering(@Ctx() ctx: AuthContext) {
    return this.svc.listNumbering(ctx);
  }

  @Patch('numbering/:key')
  @RequirePermission('setting:update')
  @Validate({ params: numberingParams, body: numberingPatch })
  @Audit('numbering.update', 'NumberSequence')
  updateNumbering(@Ctx() ctx: AuthContext, @Param('key') key: string, @Body() b: z.infer<typeof numberingPatch>) {
    return this.svc.updateNumbering(ctx, key, b);
  }
}
