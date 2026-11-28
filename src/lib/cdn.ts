export function cdn(url?: string) {
  if (!url) return '';

  const BUCKET = 'products-images';
  // Taken from the project URL so the site always follows the Supabase project it is connected to
  const SUPABASE_DOMAIN = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://invalid.supabase.co').host;

  // Files shipped inside /public (hero fallbacks, icons...) are served as-is
  if (/^\/(nour99|matjari|icons|images|placeholder|fallback|logo)/.test(url)) return url;

  let finalUrl = url.replace(/^\//, '');

  if (!finalUrl.startsWith('http')) {
    const prefix = `${BUCKET}/`;
    const cleanPath = finalUrl.startsWith(prefix) ? finalUrl.slice(prefix.length) : finalUrl;
    finalUrl = `https://${SUPABASE_DOMAIN}/storage/v1/object/public/${BUCKET}/${cleanPath}`;
  }

  return finalUrl;
}
