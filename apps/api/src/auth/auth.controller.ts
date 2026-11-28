import { Body, Controller, Get, HttpCode, Inject, Post, Req, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import { z } from 'zod';
import { ENV, type Env } from '../config/env.js';
import { clientIp, type AppRequest } from '../common/auth-context.js';
import { Identity as IdentityParam, NoTenant, Public, Validate } from '../common/decorators.js';
import type { Identity } from '../common/auth-context.js';
import { unauthorized } from '../common/errors.js';
import { AuthService, type TokenPair } from './auth.service.js';
import { acceptInviteSchema, changePasswordSchema, forgotSchema, loginSchema, refreshSchema, linkContactsSchema, registerSchema, resetSchema, switchOrgSchema } from './auth.schemas.js';

const COOKIE = 'refresh_token';
const AUTH_THROTTLE = { default: { limit: 10, ttl: 60_000 } };

@ApiTags('Auth')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  /** The refresh token is returned in the body (API/mobile clients) AND as an httpOnly cookie (browsers). */
  private respond<T extends TokenPair>(res: Response, result: T): Omit<T, 'refreshId'> {
    res.cookie(COOKIE, result.refreshToken, {
      httpOnly: true,
      secure: this.env.COOKIE_SECURE,
      sameSite: 'lax',
      path: '/api/auth',
      domain: this.env.COOKIE_DOMAIN || undefined,
      maxAge: this.env.JWT_REFRESH_TTL_DAYS * 86_400_000,
    });
    const { refreshId: _omit, ...rest } = result;
    return rest;
  }

  private cookieToken(req: AppRequest): string | undefined {
    const m = /(?:^|;\s*)refresh_token=([^;]+)/.exec(req.headers.cookie ?? '');
    if (!m?.[1]) return undefined;
    try {
      return decodeURIComponent(m[1]);
    } catch {
      return undefined; // malformed percent-encoding: treat like a missing cookie (401), not a 500
    }
  }

  @Public()
  @Throttle(AUTH_THROTTLE)
  @Post('login')
  @HttpCode(200)
  @Validate({ body: loginSchema })
  @ApiOperation({ summary: 'Sign in with email and password' })
  async login(@Body() body: z.infer<typeof loginSchema>, @Req() req: AppRequest, @Res({ passthrough: true }) res: Response) {
    return this.respond(res, await this.auth.login(body.email, body.password, body.organization, { ip: clientIp(req), userAgent: req.headers['user-agent'] }));
  }

  @Public()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Get('demo')
  @ApiOperation({ summary: 'Is the public read-only demo available on this server?' })
  demoStatus() {
    return { enabled: this.env.PUBLIC_DEMO_ENABLED };
  }

  @Public()
  @Throttle(AUTH_THROTTLE)
  @Post('demo')
  @HttpCode(200)
  @ApiOperation({ summary: 'Start a session in the public, read-only demo (404 unless the demo is enabled)' })
  async demo(@Req() req: AppRequest, @Res({ passthrough: true }) res: Response) {
    return this.respond(res, await this.auth.demoLogin({ ip: clientIp(req), userAgent: req.headers['user-agent'] }));
  }

  @Public()
  @Throttle(AUTH_THROTTLE)
  @Post('register')
  @Validate({ body: registerSchema })
  @ApiOperation({ summary: 'Create a Client Hub account' })
  async register(@Body() body: z.infer<typeof registerSchema>, @Req() req: AppRequest, @Res({ passthrough: true }) res: Response) {
    return this.respond(res, await this.auth.register(body, { ip: clientIp(req), userAgent: req.headers['user-agent'] }));
  }

  @Public()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Post('refresh')
  @HttpCode(200)
  @Validate({ body: refreshSchema })
  @ApiOperation({ summary: 'Rotate the refresh token and get a new access token' })
  async refresh(@Body() body: z.infer<typeof refreshSchema>, @Req() req: AppRequest, @Res({ passthrough: true }) res: Response) {
    const raw = body.refreshToken ?? this.cookieToken(req);
    if (!raw) throw unauthorized('INVALID_REFRESH_TOKEN', 'Refresh token is missing');
    return this.respond(res, await this.auth.refresh(raw, { ip: clientIp(req), userAgent: req.headers['user-agent'] }));
  }

  @Public()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Post('logout')
  @HttpCode(204)
  @Validate({ body: refreshSchema })
  async logout(@Body() body: z.infer<typeof refreshSchema>, @Req() req: AppRequest, @Res({ passthrough: true }) res: Response) {
    await this.auth.logout(body.refreshToken ?? this.cookieToken(req));
    res.clearCookie(COOKIE, { path: '/api/auth', domain: this.env.COOKIE_DOMAIN || undefined });
  }

  @NoTenant()
  @ApiBearerAuth()
  @Get('me')
  @ApiOperation({ summary: 'Current user, memberships, permissions and enabled modules of the active organization' })
  me(@IdentityParam() id: Identity) {
    if (!id.userId) throw unauthorized('USER_REQUIRED', 'This endpoint requires a user session');
    return this.auth.profile(id.userId, id.orgId);
  }

  @NoTenant()
  @ApiBearerAuth()
  @Post('switch-organization')
  @HttpCode(200)
  @Validate({ body: switchOrgSchema })
  async switchOrg(@Body() body: z.infer<typeof switchOrgSchema>, @IdentityParam() id: Identity, @Req() req: AppRequest, @Res({ passthrough: true }) res: Response) {
    if (!id.userId) throw unauthorized('USER_REQUIRED', 'This endpoint requires a user session');
    return this.respond(res, await this.auth.switchOrganization(id.userId, body.organizationId, { ip: clientIp(req), userAgent: req.headers['user-agent'] }));
  }

  @NoTenant()
  @ApiBearerAuth()
  @Post('change-password')
  @HttpCode(204)
  @Validate({ body: changePasswordSchema })
  async changePassword(@Body() body: z.infer<typeof changePasswordSchema>, @IdentityParam() id: Identity) {
    if (!id.userId) throw unauthorized('USER_REQUIRED', 'This endpoint requires a user session');
    await this.auth.changePassword(id.userId, body.currentPassword, body.newPassword);
  }

  @NoTenant()
  @ApiBearerAuth()
  @Post('logout-all')
  @HttpCode(204)
  async logoutAll(@IdentityParam() id: Identity) {
    if (id.userId) await this.auth.logoutAll(id.userId);
  }

  @Public()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post('forgot-password')
  @HttpCode(202)
  @Validate({ body: forgotSchema })
  @ApiOperation({ summary: 'Request a password reset email (always 202, never reveals whether the email exists)' })
  async forgot(@Body() body: z.infer<typeof forgotSchema>) {
    await this.auth.requestPasswordReset(body.email);
    return { status: 'accepted' };
  }

  @Public()
  @Throttle(AUTH_THROTTLE)
  @Post('reset-password')
  @HttpCode(204)
  @Validate({ body: resetSchema })
  async reset(@Body() body: z.infer<typeof resetSchema>) {
    await this.auth.resetPassword(body.token, body.password);
  }

  @Public()
  @Throttle(AUTH_THROTTLE)
  @Post('link-contacts')
  @HttpCode(200)
  @Validate({ body: linkContactsSchema })
  @ApiOperation({ summary: 'Confirm the e-mailed link: connects orders placed as a guest with this e-mail to the Client Hub account' })
  linkContacts(@Body() body: z.infer<typeof linkContactsSchema>) {
    return this.auth.linkContacts(body.token);
  }

  @NoTenant()
  @ApiBearerAuth()
  @Throttle({ default: { limit: 3, ttl: 60_000 } })
  @Post('link-contacts/request')
  @HttpCode(202)
  @ApiOperation({ summary: 'E-mail the confirmation link again (always 202; nothing is sent when there is nothing to link)' })
  async requestLink(@IdentityParam() id: Identity) {
    if (!id.userId) throw unauthorized('USER_REQUIRED', 'This endpoint requires a user session');
    await this.auth.requestContactLink(id.userId);
    return { status: 'accepted' };
  }

  @Public()
  @Throttle(AUTH_THROTTLE)
  @Post('accept-invite')
  @Validate({ body: acceptInviteSchema })
  async acceptInvite(@Body() body: z.infer<typeof acceptInviteSchema>, @Req() req: AppRequest, @Res({ passthrough: true }) res: Response) {
    const result = await this.auth.acceptInvite(body.token, body.name, body.password, { ip: clientIp(req), userAgent: req.headers['user-agent'] });
    // Existing accounts are not signed in by an invitation link; they log in with their own credentials.
    return 'accepted' in result ? result : this.respond(res, result);
  }
}
