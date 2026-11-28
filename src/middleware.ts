import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@supabase/ssr';
import createIntlMiddleware from 'next-intl/middleware';
import { routing } from './i18n/routing';

const handleI18nRouting = createIntlMiddleware(routing);

// Server-side subscription check (the client-side guard alone can be bypassed).
// Cached for 60s per instance. Fails OPEN on any error so a DB hiccup never takes the store down.
let dueCache: { expired: boolean; at: number } | null = null;
async function isSubscriptionExpired(): Promise<boolean> {
  if (dueCache && Date.now() - dueCache.at < 60_000) return dueCache.expired;
  try {
    const res = await fetch(
      `${process.env.NEXT_PUBLIC_SUPABASE_URL}/rest/v1/store?id=eq.${STORE_ID}&select=due`,
      {
        headers: {
          apikey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
          Authorization: `Bearer ${process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!}`,
        },
        cache: 'no-store',
      }
    );
    if (!res.ok) return false;
    const rows = (await res.json()) as { due: string | null }[];
    const due = rows?.[0]?.due;
    const expired = !!due && new Date(due) < new Date();
    dueCache = { expired, at: Date.now() };
    return expired;
  } catch {
    return false;
  }
}

const STORE_ID = Number(process.env.NEXT_PUBLIC_STORE_ID ?? 1);
const SUBSCRIPTION_EXEMPT = ['dashboard', 'login', 'SubscriptionEnded'];

export async function middleware(request: NextRequest) {
  const response = handleI18nRouting(request) ?? NextResponse.next();

  const { pathname } = request.nextUrl;
  const segments = pathname.split('/').filter(Boolean);
  const hasLocale = (routing.locales as readonly string[]).includes(segments[0]);
  const locale = hasLocale ? segments[0] : routing.defaultLocale;
  const section = hasLocale ? segments[1] : segments[0];

  if (section !== 'dashboard') {
    if (!SUBSCRIPTION_EXEMPT.includes(section ?? '') && (await isSubscriptionExpired())) {
      const url = request.nextUrl.clone();
      url.pathname = `/${locale}/SubscriptionEnded`;
      url.search = '';
      return NextResponse.redirect(url);
    }
    return response;
  }

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll: () => request.cookies.getAll(),
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) => {
            request.cookies.set(name, value);
            response.cookies.set(name, value);
          });
        },
      },
    }
  );

  let user = null;
  try {
    const { data, error } = await supabase.auth.getUser();
    if (!error) user = data.user;
    else if (/refresh token/i.test(error.message)) {
      // Stale cookie (e.g. user was recreated): drop it locally and treat as signed out
      await supabase.auth.signOut({ scope: 'local' }).catch(() => {});
    }
  } catch {
    user = null;
  }

  // Single source of truth: the same is_admin() function the database policies use.
  let isAdmin = false;
  if (user) {
    const { data } = await supabase.rpc('is_admin');
    isAdmin = data === true;
  }

  if (!isAdmin) {
    const redirectUrl = request.nextUrl.clone();
    redirectUrl.pathname = `/${locale}/login`;
    redirectUrl.search = '';
    return NextResponse.redirect(redirectUrl);
  }

  return response;
}

export const config = {
  matcher: ['/', '/((?!api|_next|_vercel|.*\\..*).*)'],
};
