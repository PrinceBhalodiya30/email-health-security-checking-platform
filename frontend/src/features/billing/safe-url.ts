/** Only follow a provider URL over HTTPS. */
export function isSafeCheckoutUrl(url: string): boolean {
  try {
    return new URL(url).protocol === "https:";
  } catch {
    return false;
  }
}
