/** Only follow a provider URL over HTTPS. */
export function isSafeCheckoutUrl(
  url: string | null | undefined,
): url is string {
  if (!url) return false;
  try {
    return new URL(url).protocol === "https:";
  } catch {
    return false;
  }
}
