import { Controller, Get, Header, HttpCode, Post, Query, Res } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import type { z } from 'zod';
import { Public, Validate } from '../common/decorators.js';
import { DomainError } from '../common/errors.js';
import { unsubscribeQuery } from './marketing.schemas.js';
import { escapeHtml } from './render.js';
import { UnsubscribeService } from './unsubscribe.service.js';

const THROTTLE = { default: { limit: 20, ttl: 60_000 } };

const page = (title: string, body: string) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${escapeHtml(title)}</title></head><body style="font-family:system-ui,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem;line-height:1.5"><h1 style="font-size:1.4rem">${escapeHtml(title)}</h1>${body}</body></html>`;

/**
 * Public unsubscribe page (the link inside every campaign e-mail). GET only shows a confirmation form, so mail scanners that
 * pre-fetch links cannot unsubscribe anyone; POST (the form, or an RFC 8058 one-click request) performs it. The HMAC token is the
 * only credential and carries no personal data.
 */
@ApiExcludeController()
@Controller('public/marketing')
export class PublicMarketingController {
  constructor(private readonly unsub: UnsubscribeService) {}

  @Public()
  @Throttle(THROTTLE)
  @Get('unsubscribe')
  @Header('Content-Type', 'text/html; charset=utf-8')
  @Header('Cache-Control', 'no-store')
  @Validate({ query: unsubscribeQuery })
  async confirmPage(@Query() q: z.infer<typeof unsubscribeQuery>, @Res({ passthrough: true }) res: Response) {
    try {
      const d = await this.unsub.describe(q.token);
      return page(
        'Unsubscribe',
        `<p>Stop receiving marketing messages from <strong>${escapeHtml(d.organizationName)}</strong>?</p><form method="post" action="?token=${encodeURIComponent(q.token)}"><button type="submit" style="padding:.6rem 1.2rem;font-size:1rem">Unsubscribe</button></form>`,
      );
    } catch (e) {
      if (e instanceof DomainError) {
        res.status(e.getStatus());
        return page('Link not valid', '<p>This unsubscribe link is not valid or has expired.</p>');
      }
      throw e;
    }
  }

  @Public()
  @Throttle(THROTTLE)
  @Post('unsubscribe')
  @HttpCode(200)
  @Header('Content-Type', 'text/html; charset=utf-8')
  @Header('Cache-Control', 'no-store')
  @Validate({ query: unsubscribeQuery })
  async perform(@Query() q: z.infer<typeof unsubscribeQuery>, @Res({ passthrough: true }) res: Response) {
    try {
      const r = await this.unsub.unsubscribe(q.token);
      return page('You are unsubscribed', `<p>You will no longer receive marketing messages from <strong>${escapeHtml(r.organizationName)}</strong>.</p>`);
    } catch (e) {
      if (e instanceof DomainError) {
        res.status(e.getStatus());
        return page('Link not valid', '<p>This unsubscribe link is not valid or has expired.</p>');
      }
      throw e;
    }
  }
}
