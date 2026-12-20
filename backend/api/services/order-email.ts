import { env } from "cloudflare:workers";
import { brandName } from "@shared/brand";

const runtime = env as unknown as Record<string, string | undefined>;
const emailPattern = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
const cleanLine = (value: string, max = 160) => value.replace(/[\r\n\u0000-\u001f]+/g, " ").trim().slice(0, max);

function emailConfig() {
  const provider = (runtime.ORDER_EMAIL_PROVIDER || runtime.ACCOUNT_EMAIL_PROVIDER || "").trim().toLowerCase();
  const from = (runtime.ORDER_EMAIL_FROM || runtime.ACCOUNT_EMAIL_FROM || "").trim();
  const apiKey = (runtime.RESEND_API_KEY || "").trim();
  if (provider !== "resend" || !/^re_[A-Za-z0-9_-]{12,}$/.test(apiKey) ||
      !emailPattern.test(from) || /@resend\.dev$/i.test(from)) {
    return null;
  }
  return { from, apiKey };
}

function storefrontOrigin(): string | null {
  try {
    const url = new URL(runtime.STOREFRONT_URL ?? "");
    if (url.protocol === "https:" && !url.username && !url.password && url.pathname === "/" && !url.search && !url.hash) {
      return url.origin;
    }
  } catch { /* ignore invalid storefront URL */ }
  return null;
}

function formatMoney(amountCents: number, currency = "USD") {
  return `$${(amountCents / 100).toFixed(2)} ${cleanLine(currency, 8) || "USD"}`;
}

export function orderEmailConfigured(): boolean {
  return Boolean(emailConfig());
}

async function sendResendText(to: string, subject: string, text: string): Promise<boolean> {
  const cfg = emailConfig();
  const recipient = to.trim().toLowerCase();
  if (!cfg || !emailPattern.test(recipient) || /[\r\n]/.test(recipient)) return false;
  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(8_000),
      headers: {
        Authorization: `Bearer ${cfg.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: cfg.from,
        to: [recipient],
        subject: cleanLine(subject, 200),
        text,
      }),
    });
    if (!response.ok) {
      await response.body?.cancel();
      return false;
    }
    const payload = await response.json().catch(() => null) as { id?: unknown } | null;
    return typeof payload?.id === "string" && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(payload.id);
  } catch {
    return false;
  }
}

export async function sendOrderSavedEmail(input: {
  to: string; orderNumber: string; productName: string; amountCents: number; currency?: string;
}): Promise<boolean> {
  const number = cleanLine(input.orderNumber, 32);
  const items = cleanLine(input.productName, 160);
  const total = formatMoney(input.amountCents, input.currency);
  const origin = storefrontOrigin();
  const trackUrl = origin ? `${origin}/track?order=${encodeURIComponent(number)}` : "";
  const lines = [
    `Thank you for your order with ${brandName}.`,
    `Order number: ${number}`,
    `Items: ${items}`,
    `Order total: ${total}`,
    trackUrl ? `Track or pay for your order: ${trackUrl}` : "",
    "",
    `感谢你在 ${brandName} 下单。`,
    `订单号：${number}`,
    `商品：${items}`,
    `订单金额：${total}`,
    trackUrl ? `订单查询与付款入口：${trackUrl}` : "",
  ].filter((line, index, all) => line !== "" || (index > 0 && all[index - 1] !== ""));
  return sendResendText(input.to, `${brandName} Order ${number} received / 订单已创建`, lines.join("\n"));
}

export async function sendOrderPaidEmail(input: {
  to: string; orderNumber: string; productName: string; amountCents: number; currency?: string;
}): Promise<boolean> {
  const number = cleanLine(input.orderNumber, 32);
  const items = cleanLine(input.productName, 160);
  const total = formatMoney(input.amountCents, input.currency);
  const origin = storefrontOrigin();
  const trackUrl = origin ? `${origin}/track?order=${encodeURIComponent(number)}` : "";
  const lines = [
    `We have confirmed your payment for ${brandName} order ${number}.`,
    `Items: ${items}`,
    `Amount paid: ${total}`,
    trackUrl ? `Track fulfillment progress: ${trackUrl}` : "",
    "",
    `你的 ${brandName} 订单 ${number} 已确认收款，我们将尽快审核并安排发货。`,
    `商品：${items}`,
    `实付金额：${total}`,
    trackUrl ? `查看履约进度：${trackUrl}` : "",
  ].filter((line, index, all) => line !== "" || (index > 0 && all[index - 1] !== ""));
  return sendResendText(input.to, `${brandName} Payment confirmed for ${number} / 订单已确认收款`, lines.join("\n"));
}

export async function sendOrderShippedEmail(input: {
  to: string; orderNumber: string; productName: string; carrierCode: string; trackingNumber: string; trackingUrl?: string | null;
}): Promise<boolean> {
  const number = cleanLine(input.orderNumber, 32);
  const items = cleanLine(input.productName, 160);
  const carrier = cleanLine(input.carrierCode, 40);
  const tracking = cleanLine(input.trackingNumber, 100);
  const origin = storefrontOrigin();
  const trackUrl = origin ? `${origin}/track?order=${encodeURIComponent(number)}` : "";
  const carrierUrl = input.trackingUrl && /^https:\/\//.test(input.trackingUrl) ? input.trackingUrl : "";
  const lines = [
    `Your ${brandName} order ${number} has shipped!`,
    `Items: ${items}`,
    `Carrier: ${carrier}`,
    `Tracking number: ${tracking}`,
    carrierUrl ? `Carrier tracking: ${carrierUrl}` : "",
    trackUrl ? `Order details: ${trackUrl}` : "",
    "",
    `你的 ${brandName} 订单 ${number} 已发货！`,
    `商品：${items}`,
    `承运商：${carrier}`,
    `运单号：${tracking}`,
    carrierUrl ? `物流查询链接：${carrierUrl}` : "",
    trackUrl ? `商城订单进度：${trackUrl}` : "",
  ].filter((line, index, all) => line !== "" || (index > 0 && all[index - 1] !== ""));
  return sendResendText(input.to, `${brandName} Order ${number} shipped / 订单已发货`, lines.join("\n"));
}

export async function sendOrderRefundedEmail(input: {
  to: string; orderNumber: string; productName: string; amountCents: number; currency?: string; refundReference: string;
}): Promise<boolean> {
  const number = cleanLine(input.orderNumber, 32);
  const items = cleanLine(input.productName, 160);
  const total = formatMoney(input.amountCents, input.currency);
  const ref = cleanLine(input.refundReference, 100);
  const origin = storefrontOrigin();
  const trackUrl = origin ? `${origin}/track?order=${encodeURIComponent(number)}` : "";
  const lines = [
    `A refund of ${total} has been processed for your ${brandName} order ${number}.`,
    `Items: ${items}`,
    `Refund reference: ${ref}`,
    trackUrl ? `Order details: ${trackUrl}` : "",
    "",
    `你的 ${brandName} 订单 ${number} 已处理退款 ${total}，款项将按原支付渠道退回。`,
    `商品：${items}`,
    `退款流水号：${ref}`,
    trackUrl ? `查看订单详情：${trackUrl}` : "",
  ].filter((line, index, all) => line !== "" || (index > 0 && all[index - 1] !== ""));
  return sendResendText(input.to, `${brandName} Refund processed for ${number} / 退款已处理`, lines.join("\n"));
}
