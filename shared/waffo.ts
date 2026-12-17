export function waffoCheckoutUrl(value: string) {
  try {
    const url = new URL(value);
    if (!url.username && !url.password && ["https://checkout.waffo.com", "https://cashier.waffo.com"].includes(url.origin)) {
      return url.href;
    }
  } catch { /* An invalid action must never navigate the browser. */ }
  return null;
}
