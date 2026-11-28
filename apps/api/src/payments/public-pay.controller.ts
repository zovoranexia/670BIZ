import { Body, Controller, Get, HttpCode, Inject, Param, Post, Req, Res, StreamableFile } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import { z } from 'zod';
import { clientIp, type AppRequest } from '../common/auth-context.js';
import { Public, Validate } from '../common/decorators.js';
import { DomainError, notFound } from '../common/errors.js';
import { ENV, type Env } from '../config/env.js';
import { PdfService } from '../invoicing/pdf.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { GatewayService } from './gateway.service.js';

const tokenParam = z.object({ token: z.string().min(20).max(100) });
const payBody = z.object({ configId: z.string().min(1) });

/**
 * Public invoice page backing /pay/[token]: view, download the PDF and pay with no
 * login. The 256-bit token is the only credential; unknown, revoked and expired
 * tokens all answer 404 so tokens cannot be probed.
 */
@ApiTags('Public pay link')
@Controller('public/pay')
export class PublicPayController {
  constructor(
    @Inject(ENV) private readonly env: Env,
    private readonly prisma: PrismaService,
    private readonly gateways: GatewayService,
    private readonly pdf: PdfService,
  ) {}

  private async resolve(token: string) {
    const link = await this.prisma.payLink.findUnique({ where: { token }, include: { invoice: { include: { lines: { orderBy: { position: 'asc' } }, contact: { select: { name: true, email: true } }, organization: { select: { id: true, name: true, logoUrl: true, brandPrimaryHex: true, brandAccentHex: true, invoiceFooter: true, defaultLocale: true } } } } } });
    if (!link || link.revokedAt || (link.expiresAt && link.expiresAt < new Date())) throw notFound('Invoice');
    if (link.invoice.status === 'DRAFT') throw notFound('Invoice');
    return link;
  }

  private log(link: { id: string; organizationId: string; invoiceId: string }, action: 'VIEWED' | 'DOWNLOADED_PDF', req: AppRequest) {
    return this.prisma.invoiceAccessLog.create({ data: { organizationId: link.organizationId, invoiceId: link.invoiceId, payLinkId: link.id, action, ipAddress: clientIp(req), userAgent: req.headers['user-agent']?.slice(0, 300) } });
  }

  @Public()
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Get(':token')
  @Validate({ params: tokenParam })
  async view(@Param('token') token: string, @Req() req: AppRequest) {
    const link = await this.resolve(token);
    const inv = link.invoice;
    await this.log(link, 'VIEWED', req);
    await this.prisma.payLink.update({ where: { id: link.id }, data: { viewCount: { increment: 1 }, lastViewedAt: new Date() } });
    if (inv.status === 'SENT') await this.prisma.invoice.update({ where: { id: inv.id }, data: { status: 'VIEWED', firstViewedAt: inv.firstViewedAt ?? new Date() } });
    const payable = ['SENT', 'VIEWED', 'PARTIALLY_PAID', 'OVERDUE'].includes(inv.status) && inv.balanceDue.greaterThan(0);
    return {
      invoice: {
        number: inv.number, status: inv.status === 'SENT' ? 'VIEWED' : inv.status, issueDate: inv.issueDate, dueDate: inv.dueDate, currencyCode: inv.currencyCode, reference: inv.reference, notes: inv.notes, terms: inv.terms,
        subtotal: inv.subtotal, discountTotal: inv.discountTotal, taxTotal: inv.taxTotal, shippingAmount: inv.shippingAmount, total: inv.total, amountPaid: inv.amountPaid, balanceDue: inv.balanceDue,
        lines: inv.lines.map((l) => ({ description: l.description, quantity: l.quantity, unitPrice: l.unitPrice, taxPercent: l.taxPercent, lineTotal: l.lineTotal })),
        customer: { name: inv.contact.name },
      },
      organization: inv.organization && { name: inv.organization.name, logoUrl: inv.organization.logoUrl, brandPrimaryHex: inv.organization.brandPrimaryHex, brandAccentHex: inv.organization.brandAccentHex, footer: inv.organization.invoiceFooter, locale: inv.organization.defaultLocale },
      payable,
      methods: payable ? await this.gateways.methodsFor(inv.organizationId, inv.currencyCode) : [],
    };
  }

  @Public()
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Get(':token/pdf')
  @Validate({ params: tokenParam })
  async download(@Param('token') token: string, @Req() req: AppRequest, @Res({ passthrough: true }) res: Response) {
    const link = await this.resolve(token);
    await this.log(link, 'DOWNLOADED_PDF', req);
    const { buffer, filename } = await this.pdf.invoicePdf(link.organizationId, link.invoiceId);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    return new StreamableFile(buffer);
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post(':token/pay')
  @HttpCode(200)
  @Validate({ params: tokenParam, body: payBody })
  async pay(@Param('token') token: string, @Body() body: z.infer<typeof payBody>) {
    const link = await this.resolve(token);
    if (!['SENT', 'VIEWED', 'PARTIALLY_PAID', 'OVERDUE'].includes(link.invoice.status)) throw new DomainError(409, 'INVOICE_NOT_PAYABLE', 'This invoice cannot be paid');
    return this.gateways.initiate({
      payLinkId: link.id, organizationId: link.organizationId, invoiceId: link.invoiceId, configId: body.configId,
      returnUrl: `${this.env.APP_URL}/pay/${token}?paid=1`, cancelUrl: `${this.env.APP_URL}/pay/${token}?cancelled=1`,
    });
  }
}
