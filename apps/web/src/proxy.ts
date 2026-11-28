import { NextResponse, type NextRequest } from 'next/server';
import createMiddleware from 'next-intl/middleware';
import { routing } from './i18n/routing';

const handleI18n = createMiddleware(routing);

/**
 * Next.js 16 "proxy" (formerly middleware): locale negotiation and rewrites
 * (English lives unprefixed at "/", others at /pt /tet /id).
 *
 * The matcher is deliberately `/:path*` with the exclusions done in code: a
 * negative-lookahead matcher regex silently skipped every path except "/" here,
 * which 404'd all default-locale routes.
 */
export default function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  if (pathname.startsWith('/api') || pathname.startsWith('/_next') || pathname.startsWith('/_vercel') || /\.[a-zA-Z0-9]+$/.test(pathname)) {
    return NextResponse.next();
  }
  return handleI18n(request);
}

export const config = { matcher: '/:path*' };
