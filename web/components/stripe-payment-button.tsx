"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import type { StoreLocale } from "@shared/catalog";

import { waffoCheckoutUrl } from "@shared/waffo";

type Provider = "stripe" | "waffo";
const endpoint = (provider: Provider) => "/api/v1/payments/" + provider;
const labels = {
  en: { pay: "Pay by card or Apple Pay", opening: "Opening secure payment…", changed: "Payment is unavailable for this order. Check stock and delivery or save a new checkout.", error: "Stripe is temporarily unavailable. Please try again.", paid: "Stripe confirmed payment. Look up the order again for its updated status.", pending: "Stripe has not confirmed payment yet. Check this order again shortly.", next: "Save the order to continue to secure payment. Eligible devices can use Apple Pay.", returned: "You returned from Stripe. Enter your checkout email to check the payment status." },
  zh: { pay: "用银行卡或 Apple Pay 付款", opening: "正在打开安全收银台…", changed: "该订单暂无法付款。请核对库存和配送，必要时重新下单。", error: "Stripe 暂时不可用，请稍后重试。", paid: "Stripe 已确认付款。请重新查询订单以查看最新状态。", pending: "Stripe 尚未确认付款，请稍后重新查询订单。", next: "保存订单后可前往安全收银台，符合条件的设备可使用 Apple Pay。", returned: "已从 Stripe 返回。请用下单邮箱查询实际付款状态。" },
  es: { pay: "Pagar con tarjeta o Apple Pay", opening: "Abriendo el pago seguro…", changed: "Este pedido no se puede pagar. Revisa las existencias y la entrega o guarda un nuevo pedido.", error: "Stripe no está disponible temporalmente. Intenta de nuevo.", paid: "Stripe confirmó el pago. Consulta el pedido de nuevo para ver el estado actualizado.", pending: "Stripe aún no ha confirmado el pago. Consulta el pedido en unos instantes.", next: "Guarda el pedido para continuar al pago seguro. Los dispositivos compatibles pueden usar Apple Pay.", returned: "Has vuelto de Stripe. Introduce el correo del pedido para consultar el pago." },
} as const;
const waffoLabels = {
  en: { pay: "Pay with Waffo", next: "Save your order to choose a payment method with Waffo.", returned: "Enter your checkout email to verify payment." },
  zh: { pay: "使用 Waffo 付款", next: "保存订单后，可在 Waffo 收银台选择付款方式。", returned: "请用下单邮箱核实付款结果。" },
  es: { pay: "Pagar con Waffo", next: "Guarda el pedido para elegir cómo pagar con Waffo.", returned: "Introduce el correo del pedido para verificar el pago." },
} as const;
export function paymentCopy(locale: StoreLocale, provider?: Provider) {
  const base = labels[locale];
  if (provider !== "waffo") return { ...base, returned: waffoLabels[locale].returned };
  return { ...base, ...waffoLabels[locale], error: base.error.replace("Stripe", "Waffo"),
    pending: base.pending.replace("Stripe", "Waffo"), paid: base.paid.replace("Stripe", "Waffo") };
}

export function useCheckoutProviders() {
  const [providers, setProviders] = useState<Provider[]>([]);
  useEffect(() => {
    const controller = new AbortController();
    const choices: Provider[] = ["waffo", "stripe"];
    void Promise.all(choices.map(async (provider) => {
      try {
        const response = await fetch(endpoint(provider), { cache: "no-store", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]) });
        return response.ok && (await response.json() as { available?: boolean }).available === true;
      } catch { return false; }
    })).then((results) => {
      if (!controller.signal.aborted) setProviders(choices.filter((_, i) => results[i]));
    });
    return () => controller.abort();
  }, []);
  return providers;
}

export function CheckoutPaymentButton({ orderNumber, email, locale, provider }: {
  orderNumber: string; email: string; locale: StoreLocale; provider: Provider;
}) {
  const copy = paymentCopy(locale, provider);
  const busy = useRef(false);
  const [loading, setLoading] = useState(false);
  const [feedback, setFeedback] = useState<{ text: string; error: boolean } | null>(null);
  async function pay() {
    if (busy.current) return;
    busy.current = true;
    setLoading(true);
    setFeedback(null);
    try {
      const response = await fetch(endpoint(provider), {
        method: "POST", cache: "no-store", signal: AbortSignal.timeout(25_000),
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ orderNumber, email }),
      });
      if (!response.ok) {
        setFeedback({ text: response.status === 409 || response.status === 404 ? copy.changed : copy.error, error: true });
        return;
      }
      const result = await response.json() as { checkoutUrl?: string; state?: string };
      if (result.state === "paid" || result.state === "pending") {
        setFeedback({ text: result.state === "paid" ? copy.paid : copy.pending, error: false });
        return;
      }
      const url = new URL(result.checkoutUrl ?? "");
      if (provider === "waffo" ? !waffoCheckoutUrl(url.href) : url.origin !== "https://checkout.stripe.com" || url.username || url.password ||
          !url.pathname.startsWith("/c/pay/")) throw new Error("invalid_checkout_url");
      window.location.assign(url.href);
    } catch { setFeedback({ text: copy.error, error: true }); }
    finally { busy.current = false; setLoading(false); }
  }
  return <div>
    <Button type="button" onClick={() => void pay()} disabled={loading}>{loading ? copy.opening : copy.pay}</Button>
    {feedback && <p role={feedback.error ? "alert" : "status"}>{feedback.text}</p>}
  </div>;
}
