"use client";

import { brandName } from "@shared/brand";
import Image from "@/components/product-image";
import { productOptionCopy } from "@/components/product-options";
import { useEffect, useMemo, useRef, useState, useTransition, type ComponentProps, type FormEvent } from "react";
import {
  ArrowLeft,
  Check,
  Clock3,
  Globe2,
  LockKeyhole,
  PackageCheck,
  ShieldCheck,
  ShoppingBag,
  Truck,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { CheckoutPaymentButton, paymentCopy, useCheckoutProviders } from "@/components/stripe-payment-button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import {
  CART_STORAGE_KEY,
  MAX_BAG_LINES,
  DESTINATION_STORAGE_KEY,
  destinations,
  type DestinationCode,
  type StoreLocale,
} from "@shared/catalog";
import { useLiveCatalog, useStoreLocale } from "@/hooks/use-storefront";
import { commerceCopy } from "@/lib/commerce-copy";
import { checkoutAttemptForRecovery, clearCheckoutRetry, fetchLiveCatalog, finishCheckoutAttempt, flattenCatalogProducts, markCheckoutAttempted, parseShoppingBag, readBrowserValue, retryKeyFor, scrollWithoutMotion, shoppingBagNeedsReview, shoppingBagSignature, writeBrowserValue } from "@/lib/storefront";
import { variantLabel } from "@shared/variants";
import { createPendingOrderAction } from "./actions";
import { availableShippingMethod, fetchShippingQuotes, reviewShippingQuote } from "@/lib/shipping";
import type { ShippingQuotesResponse } from "@shared/shipping";

type CheckoutStep = 1 | 2 | 3;
type DeliveryMethod = "standard" | "express" | "priority";
type CheckoutFields = {
  email: string;
  firstName: string;
  lastName: string;
  address: string;
  apartment: string;
  city: string;
  region: string;
  postal: string;
  phone: string;
};
type FieldName = keyof CheckoutFields;

const initialFields: CheckoutFields = {
  email: "",
  firstName: "",
  lastName: "",
  address: "",
  apartment: "",
  city: "",
  region: "",
  postal: "",
  phone: "",
};

const deliveryOptions: Array<{
  id: DeliveryMethod;
  icon: typeof Truck;
}> = [
  { id: "standard", icon: Truck },
  { id: "express", icon: PackageCheck },
  { id: "priority", icon: ShieldCheck },
];

export default function CheckoutPage() {
  const [locale, setLocale] = useStoreLocale();
  const t = commerceCopy(locale);
  const { products, loading: catalogLoading, error: catalogError, reload: reloadCatalog, updateProducts } = useLiveCatalog();
  const [cart, setCart] = useState<Record<string, number>>({});
  const [destination, setDestination] = useState<DestinationCode>("US");
  const [step, setStep] = useState<CheckoutStep>(1);
  const [deliveryMethod, setDeliveryMethod] = useState<DeliveryMethod>("standard");
  const [fields, setFields] = useState<CheckoutFields>(initialFields);
  const [errors, setErrors] = useState<Partial<Record<FieldName, string>>>({});
  const [marketing, setMarketing] = useState(false);
  const [saveAddress, setSaveAddress] = useState(true);
  const [hydrated, setHydrated] = useState(false);
  const [signedInUser, setSignedInUser] = useState<{ email: string | null; nickname: string } | null>(null);
  const [orderNumber, setOrderNumber] = useState<string | null>(null);
  const [receiptEmail, setReceiptEmail] = useState("");
  const providers = useCheckoutProviders();
  const paymentAvailable = providers.length > 0;
  const checkoutCopy = paymentCopy(locale, providers[0]);
  const paymentNote = paymentAvailable ? {
    en: "Stock and delivery are rechecked before payment. We reserve items while you pay.",
    zh: "付款前会重新核对库存和配送，付款期间会为你预留商品。",
    es: "Verificamos el inventario y el envío antes del pago. Reservamos los artículos mientras pagas.",
  }[locale] : t.noReservation;
  const [submissionError, setSubmissionError] = useState("");
  const [recoveryAttempt, setRecoveryAttempt] = useState<ReturnType<typeof checkoutAttemptForRecovery>>(null);
  const [recoveredReceipt, setRecoveredReceipt] = useState(false);
  const [recoveryError, setRecoveryError] = useState("");
  const [bagRecovered, setBagRecovered] = useState(false);
  const [storageUnavailable, setStorageUnavailable] = useState(false);
  const [savedTotalCents, setSavedTotalCents] = useState(0);
  const [needsConfirmation, setNeedsConfirmation] = useState(false);
  const [isSubmitting, startSubmit] = useTransition();
  const [quoteAttempt, setQuoteAttempt] = useState(0);
  // Live refreshes may update the display, but only step 2 records shopper acceptance.
  const [reviewedShipping, setReviewedShipping] = useState<ShippingQuotesResponse | null>(null);
  const [quoteState, setQuoteState] = useState<{ key: string; response: ShippingQuotesResponse | null; error: boolean }>({ key: "", response: null, error: false });
  const errorSummaryRef = useRef<HTMLDivElement>(null);
  const submittingRef = useRef(false);
  // Contact/address data exists only in this page's memory, never in persisted retry metadata.
  const lastAttemptRef = useRef<Record<string, unknown> | null>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      const restored = parseShoppingBag(readBrowserValue(CART_STORAGE_KEY));
      const storedDestination = readBrowserValue(DESTINATION_STORAGE_KEY) as DestinationCode | null;
      setCart(restored.bag);
      setBagRecovered(restored.recovered);
      setRecoveryAttempt(checkoutAttemptForRecovery(!new URLSearchParams(window.location.search).has("recover") && Object.keys(restored.bag).length > 0));
      if (storedDestination && Object.hasOwn(destinations, storedDestination)) setDestination(storedDestination);
      setHydrated(true);
    }, 0);
    return () => window.clearTimeout(timer);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/account/me", {
      method: "POST", credentials: "same-origin", cache: "no-store",
      headers: { "Content-Type": "application/json" }, body: "{}",
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]),
    }).then(async (res) => {
      if (!res.ok) return;
      const body = await res.json().catch(() => null) as { success?: boolean; data?: { email?: string | null; nickname?: string | null } } | null;
      if (controller.signal.aborted || !body?.success || !body.data) return;
      const email = typeof body.data.email === "string" && body.data.email.trim() ? body.data.email.trim() : null;
      const nickname = typeof body.data.nickname === "string" ? body.data.nickname.trim() : "";
      setSignedInUser({ email, nickname });
      if (email) {
        setFields((current) => (current.email.trim() ? current : { ...current, email }));
      }
      const addressRes = await fetch("/api/v1/account/address", {
        method: "GET", credentials: "same-origin", cache: "no-store",
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]),
      }).catch(() => null);
      if (!addressRes?.ok || controller.signal.aborted) return;
      const addrBody = await addressRes.json().catch(() => null) as {
        ok?: boolean;
        address?: {
          firstName?: string; lastName?: string; destination?: string;
          address?: string; apartment?: string; city?: string;
          region?: string; postal?: string; phone?: string;
        } | null;
      } | null;
      const saved = addrBody?.ok ? addrBody.address : null;
      if (!saved || controller.signal.aborted) return;
      setFields((current) => ({
        ...current,
        firstName: current.firstName.trim() ? current.firstName : (saved.firstName ?? ""),
        lastName: current.lastName.trim() ? current.lastName : (saved.lastName ?? ""),
        address: current.address.trim() ? current.address : (saved.address ?? ""),
        apartment: current.apartment.trim() ? current.apartment : (saved.apartment ?? ""),
        city: current.city.trim() ? current.city : (saved.city ?? ""),
        region: current.region.trim() ? current.region : (saved.region ?? ""),
        postal: current.postal.trim() ? current.postal : (saved.postal ?? ""),
        phone: current.phone.trim() ? current.phone : (saved.phone ?? ""),
      }));
      if (saved.destination && Object.hasOwn(destinations, saved.destination)) {
        setDestination(saved.destination as DestinationCode);
        writeBrowserValue(DESTINATION_STORAGE_KEY, saved.destination);
      }
    }).catch(() => {});
    return () => controller.abort();
  }, []);

  const cartLines = useMemo(
    () => flattenCatalogProducts(products).filter((product) => (cart[product.id] ?? 0) > 0),
    [cart, products]
  );
  const subtotal = useMemo(
    () => cartLines.reduce((sum, product) => sum + (product.priceCents ?? Math.round(product.price * 100)) * cart[product.id], 0) / 100,
    [cart, cartLines]
  );
  const shippingItemsJson = JSON.stringify(Object.entries(cart).sort(([a], [b]) => a.localeCompare(b)).map(([id, quantity]) => ({ id, quantity })));
  const quoteKey = `${destination}:${shippingItemsJson}:${cartLines.map((item) => `${item.id}:${item.priceCents}:${item.shippingWeightGrams}:${item.shippingDestinations?.join("/") ?? ""}`).join(",")}`;
  const quoteResponse = quoteState.key === quoteKey ? quoteState.response : null;
  const quoteError = quoteState.key === quoteKey && quoteState.error;
  const selectedQuote = quoteResponse?.quotes.find((quote) => quote.method === deliveryMethod);
  const shipping = selectedQuote?.available && selectedQuote.shippingCents !== null ? selectedQuote.shippingCents / 100 : null;
  const total = subtotal + (shipping ?? 0);
  const shippingUnavailable = shipping === null || quoteError;
  const tooManyLines = Object.keys(cart).length > MAX_BAG_LINES;
  const itemDestinationUnsupported = quoteResponse?.quotes.some((quote) => quote.reason === "item_destination_unsupported");
  const shippingMessage = itemDestinationUnsupported
    ? ({ en: "An item in your bag cannot ship here. Change your destination or remove the item.", zh: "购物袋中有商品无法配送到该地区。请更改收货地区或移除该商品。", es: "Un artículo de la bolsa no se puede enviar aquí. Cambia el destino o quita el artículo." })[locale]
    : tooManyLines ? productOptionCopy[locale].bagFull : quoteError
    ? ({ en: "Shipping could not be quoted. Retry before continuing.", zh: "暂时无法获取运费，请重试后继续。", es: "No se pudo calcular el envío. Reintenta antes de continuar." })[locale]
    : ({ en: "No shipping service is currently available for this destination.", zh: "该目的地目前没有可用的配送服务。", es: "No hay un servicio de envío disponible para este destino." })[locale];
  const shippingChangedMessage = ({ en: "Shipping changed. Review the updated service and price before saving.", zh: "配送信息已变化，请重新核对配送服务和价格再保存。", es: "El envío ha cambiado. Revisa el servicio y el precio antes de guardar." })[locale];
  const retryShipping = () => {
    setQuoteState({ key: quoteKey, response: null, error: false });
    setQuoteAttempt((attempt) => attempt + 1);
  };
  const requireShippingReview = (message: string) => {
    setReviewedShipping(null);
    setStep(2);
    setSubmissionError(message);
    window.setTimeout(() => errorSummaryRef.current?.focus(), 0);
  };
  const reviewUpdatedShipping = () => {
    requireShippingReview(shippingChangedMessage);
    retryShipping();
  };
  const reviewUpdatedPrices = () => {
    requireShippingReview(t.priceChanged);
    reloadCatalog();
  };
  const shippingLoadingText = ({ en: "Calculating shipping…", zh: "正在计算运费…", es: "Calculando envío…" })[locale];
  useEffect(() => {
    if (!hydrated || catalogLoading || catalogError || !cartLines.length || tooManyLines) return;
    const controller = new AbortController();
    fetchShippingQuotes(destination, JSON.parse(shippingItemsJson), controller.signal).then((response) => {
      if (controller.signal.aborted) return;
      setQuoteState({ key: quoteKey, response, error: false });
      setDeliveryMethod((current) => availableShippingMethod(response, current));
    }).catch(() => { if (!controller.signal.aborted) setQuoteState({ key: quoteKey, response: null, error: true }); });
    return () => controller.abort();
  }, [hydrated, catalogLoading, catalogError, destination, shippingItemsJson, quoteKey, cartLines.length, tooManyLines, quoteAttempt]);
  const progress = step === 1 ? 34 : step === 2 ? 67 : 100;
  const invalidBag = shoppingBagNeedsReview(cart, products);

  const updateField = (name: FieldName, value: string) => {
    setFields((current) => ({ ...current, [name]: value }));
    if (errors[name]) setErrors((current) => {
      const next = { ...current };
      delete next[name];
      return next;
    });
  };

  const validateField = (name: FieldName): string | undefined => {
    const value = fields[name].trim();
    const maxLength = { email: 254, firstName: 80, lastName: 80, address: 180, apartment: 80, city: 100, region: 100, postal: 20, phone: 30 }[name];
    if (value.length > maxLength) return t.tooLong;
    if (["apartment", "region"].includes(name)) return undefined;
    if (!value) return t.required;
    if (name === "email" && !/^\S+@\S+\.\S+$/.test(value)) return t.invalidEmail;
    if (name === "phone" && value.replace(/\D/g, "").length < 7) return t.invalidPhone;
    if (name === "postal" && value.length < 3) return t.invalidPostal;
    if (name === "address" && value.length < 3) return t.invalidAddress;
    return undefined;
  };

  const fieldsForStep: Record<CheckoutStep, FieldName[]> = {
    1: ["email", "firstName", "lastName", "address", "city", "postal", "phone"],
    2: [],
    3: [],
  };

  const validateCurrentStep = () => {
    const nextErrors: Partial<Record<FieldName, string>> = {};
    fieldsForStep[step].forEach((name) => {
      const error = validateField(name);
      if (error) nextErrors[name] = error;
    });
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length) {
      window.setTimeout(() => errorSummaryRef.current?.focus(), 0);
      return false;
    }
    return true;
  };

  const moveForward = () => {
    if (needsConfirmation) { confirmPreviousSave(); return; }
    if (catalogLoading || catalogError || invalidBag || !cartLines.length || shippingUnavailable) return;
    if (!validateCurrentStep()) return;
    if (step < 3) {
      if (step === 1 && signedInUser && saveAddress) {
        void fetch("/api/v1/account/address", {
          method: "PUT", credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            firstName: fields.firstName.trim(),
            lastName: fields.lastName.trim(),
            destination,
            address: fields.address.trim(),
            apartment: fields.apartment.trim(),
            city: fields.city.trim(),
            region: fields.region.trim(),
            postal: fields.postal.trim(),
            phone: fields.phone.trim(),
          }),
        }).catch(() => {});
      }
      if (step === 2) setReviewedShipping(quoteResponse);
      setStep((step + 1) as CheckoutStep);
      scrollWithoutMotion();
      return;
    }
    submitPendingOrder();
  };

  const acceptReceipt = (receipt: { orderNumber: string; totalCents: number }, key: string, bagSignature?: string, recovered = false, email = fields.email) => {
    const { saved, alreadyCompleted } = finishCheckoutAttempt(key, true);
    const currentBag = parseShoppingBag(readBrowserValue(CART_STORAGE_KEY)).bag;
    const matches = saved && !alreadyCompleted && bagSignature !== undefined && shoppingBagSignature(currentBag) === bagSignature;
    const cleared = !matches || writeBrowserValue(CART_STORAGE_KEY, null);
    setCart(matches ? {} : currentBag);
    setOrderNumber(receipt.orderNumber);
    setReceiptEmail(email.trim().toLowerCase());
    setSavedTotalCents(receipt.totalCents);
    setRecoveredReceipt(recovered);
    setRecoveryAttempt(null);
    lastAttemptRef.current = null;
    setNeedsConfirmation(false);
    setStorageUnavailable(!cleared || !saved);
    scrollWithoutMotion();
  };

  const recoverPreviousReceipt = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!recoveryAttempt || submittingRef.current) return;
    const attempt = recoveryAttempt;
    const email = new FormData(event.currentTarget).get("email");
    submittingRef.current = true;
    setRecoveryError("");
    startSubmit(async () => {
      try {
        const response = await fetch("/api/v1/orders/recover", {
          method: "POST", cache: "no-store", signal: AbortSignal.timeout(15_000),
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ idempotencyKey: attempt.key, email }),
        });
        if (!response.ok) {
          setRecoveryError(response.status === 404 ? t.recoveryNotFound : response.status === 422 ? t.invalidEmail : t.recoveryError);
        } else {
          const receipt = await response.json();
          if (!receipt || typeof receipt !== "object") throw new Error("invalid_receipt");
          const { ok, orderNumber, totalCents } = receipt as Record<string, unknown>;
          if (ok !== true || typeof orderNumber !== "string" || !/^MW-\d{5,8}$/.test(orderNumber)
            || typeof totalCents !== "number" || !Number.isSafeInteger(totalCents) || totalCents < 0) throw new Error("invalid_receipt");
          acceptReceipt({ orderNumber, totalCents }, attempt.key, attempt.bagSignature, true, typeof email === "string" ? email : "");
          return;
        }
      } catch { setRecoveryError(t.recoveryError); }
      finally { submittingRef.current = false; }
      window.setTimeout(() => errorSummaryRef.current?.focus(), 0);
    });
  };

  const confirmPreviousSave = () => {
    const input = lastAttemptRef.current;
    if (submittingRef.current || !input || typeof input.idempotencyKey !== "string") return;
    const key = input.idempotencyKey;
    submittingRef.current = true;
    startSubmit(async () => {
      try {
        // Recovery must not be blocked by a product becoming unavailable after the accepted request.
        const result = await createPendingOrderAction(input);
        if (result.ok) acceptReceipt(result, key, shoppingBagSignature(cart));
        else {
          setSubmissionError(t.saveError);
          if (result.status !== 503) {
            finishCheckoutAttempt(key, false);
            setNeedsConfirmation(false);
            if (result.code === "shipping_quote_changed" || result.code === "shipping_unavailable") reviewUpdatedShipping();
            else if (result.code === "price_quote_changed") reviewUpdatedPrices();
          }
          window.setTimeout(() => errorSummaryRef.current?.focus(), 0);
        }
      } catch { setSubmissionError(t.unknownResult); }
      finally { submittingRef.current = false; }
    });
  };

  const submitPendingOrder = () => {
    if (needsConfirmation) { confirmPreviousSave(); return; }
    if (submittingRef.current || invalidBag || !cartLines.length || shippingUnavailable) return;
    submittingRef.current = true;
    setSubmissionError("");
    startSubmit(async () => {
      let requestSent = false;
      try {
        const currentProducts = await fetchLiveCatalog();
        updateProducts(currentProducts);
        if (shoppingBagNeedsReview(cart, currentProducts)) {
          setSubmissionError(t.stockChanged);
          window.setTimeout(() => errorSummaryRef.current?.focus(), 0);
          return;
        }
        const currentById = new Map(flattenCatalogProducts(currentProducts).map((product) => [product.id, product]));
        if (cartLines.some((product) => currentById.get(product.id)?.price !== product.price)) {
          requireShippingReview(t.priceChanged);
          return;
        }
        const latestQuote = await fetchShippingQuotes(destination, JSON.parse(shippingItemsJson));
        const shippingReview = reviewShippingQuote(latestQuote, reviewedShipping, deliveryMethod, Math.round(subtotal * 100));
        if (shippingReview.status === "price_changed") {
          reviewUpdatedPrices();
          return;
        }
        if (shippingReview.status === "shipping_changed") {
          setQuoteState({ key: quoteKey, response: latestQuote, error: false });
          setDeliveryMethod((current) => availableShippingMethod(latestQuote, current));
          requireShippingReview(shippingChangedMessage);
          return;
        }
        const input = {
          ...Object.fromEntries(Object.entries(fields).map(([name, value]) => [name, name === "email" ? value.trim().toLowerCase() : value.trim()])),
          destination, deliveryMethod, marketingOptIn: marketing, website: "",
          shippingRevision: latestQuote.revision,
          expectedSubtotalCents: latestQuote.subtotalCents,
          expectedShippingCents: shippingReview.quote.shippingCents,
          items: Object.entries(cart).sort(([a], [b]) => a.localeCompare(b)).map(([id, quantity]) => ({ id, quantity })),
        };
        const idempotencyKey = await retryKeyFor(input);
        const bagSignature = shoppingBagSignature(cart);
        markCheckoutAttempted(idempotencyKey, bagSignature);
        lastAttemptRef.current = { ...input, idempotencyKey };
        requestSent = true;
        const result = await createPendingOrderAction(lastAttemptRef.current);
        if (!result.ok) {
          setNeedsConfirmation(result.status === 503);
          if (result.code === "idempotency_conflict") clearCheckoutRetry();
          else if (result.status !== 503) finishCheckoutAttempt(idempotencyKey, false);
          if (result.code === "price_quote_changed") {
            reviewUpdatedPrices();
          } else if (result.code === "shipping_quote_changed" || result.code === "shipping_unavailable") {
            reviewUpdatedShipping();
          } else {
            setSubmissionError(/available|inventory|stock|quantity/i.test(result.message) ? t.stockChanged : t.saveError);
          }
          window.setTimeout(() => errorSummaryRef.current?.focus(), 0);
          return;
        }
        acceptReceipt(result, idempotencyKey, bagSignature);
      } catch {
        setNeedsConfirmation(requestSent);
        setSubmissionError(requestSent ? t.unknownResult : t.saveError);
        window.setTimeout(() => errorSummaryRef.current?.focus(), 0);
      } finally { submittingRef.current = false; }
    });
  };

  const onBlur = (name: FieldName) => {
    const error = validateField(name);
    setErrors((current) => {
      const next = { ...current };
      if (error) next[name] = error;
      else delete next[name];
      return next;
    });
  };

  // An unknown result must be resolved with the original request before editing or
  // submitting another intent. Recovery does not depend on current catalog state.
  if (needsConfirmation && !orderNumber) {
    return (
      <main className="checkout-empty">
        <Clock3 aria-hidden="true" />
        <h1>{t.unknownResult}</h1>
        <p>{t.confirmPreviousBody}</p>
        {submissionError && <div className="checkout-error-summary" role="alert" tabIndex={-1} ref={errorSummaryRef}><p>{submissionError}</p></div>}
        <Button type="button" onClick={confirmPreviousSave} disabled={isSubmitting}>{isSubmitting ? t.saving : t.confirmPrevious}</Button>
      </main>
    );
  }

  if (recoveryAttempt) {
    return (
      <main className="checkout-empty">
        <Clock3 aria-hidden="true" />
        <h1>{t.recoverCheckout}</h1>
        <p>{t.recoveryHint}</p>
        <form onSubmit={recoverPreviousReceipt} className="grid w-full max-w-sm gap-4 text-left">
          <label className="checkout-field"><span>{t.email}</span><Input name="email" type="email" autoComplete="email" maxLength={254} disabled={isSubmitting} required /></label>
          {recoveryError && <div className="checkout-error-summary" role="alert" tabIndex={-1} ref={errorSummaryRef}>{recoveryError}</div>}
          <Button type="submit" disabled={isSubmitting}>{isSubmitting ? t.loading : t.recoverCheckout}</Button>
          <Button type="button" variant="outline" disabled={isSubmitting} onClick={() => { setRecoveryAttempt(null); setRecoveryError(""); }}>{t.back}</Button>
        </form>
      </main>
    );
  }

  if (orderNumber) {
    return (
      <main className="checkout-success">
        <div className="checkout-success-card">
          <span className="success-icon" aria-hidden="true"><Check /></span>
          <p className="checkout-kicker">{t.saved}</p>
          <h1>{recoveredReceipt ? t.recoveredReceiptTitle : t.savedTitle}</h1>
          <p><strong>{orderNumber}</strong>{!recoveredReceipt && !paymentAvailable && ` · ${t.savedBody}`}</p>
          <p>{t.estimate}: <strong>${(savedTotalCents / 100).toFixed(2)} USD</strong></p>
          {!recoveredReceipt && <><p>{paymentNote}</p><p>{t.dutyNote}</p></>}
          {storageUnavailable && <p role="status">{t.storage}</p>}
          {paymentAvailable && receiptEmail && providers.map(provider => <CheckoutPaymentButton key={provider} provider={provider} orderNumber={orderNumber} email={receiptEmail} locale={locale} />)}
          <div className="checkout-success-actions"><a className="checkout-primary-link" href={`/track?order=${encodeURIComponent(orderNumber)}`}>{t.track}</a><a className="checkout-secondary-link" href="/">{t.continueShopping}</a></div>
          {!recoveredReceipt && !paymentAvailable && <p className="prototype-note">{t.status}</p>}
        </div>
      </main>
    );
  }

  if (!hydrated || catalogLoading) {
    return <main className="checkout-loading" aria-busy="true" role="status"><span className="brand-mark" aria-hidden="true">M</span><p>{t.preparing}</p></main>;
  }

  if (catalogError) {
    return <main className="checkout-empty" role="alert"><h1>{t.unavailable}</h1><Button onClick={reloadCatalog}>{t.retry}</Button><a href="/">{t.backStore}</a></main>;
  }

  if (!Object.keys(cart).length) {
    return (
      <main className="checkout-empty">
        <ShoppingBag aria-hidden="true" />
        <h1>{t.empty}</h1>
        <p>{t.emptyBody}</p>
        {bagRecovered && <p role="status">{t.recovered}</p>}
        <a className="checkout-primary-link" href="/#products">{t.browse}</a>
      </main>
    );
  }

  return (
    <main className="checkout-shell">
      <header className="checkout-header">
        <a className="brand checkout-brand" href="/" aria-label={`${brandName} home`}><span className="brand-mark" aria-hidden="true">M</span><span>{brandName}</span></a>
        <label className="track-language"><Globe2 aria-hidden="true" /><span className="sr-only">{t.language}</span><select value={locale} onChange={(event) => setLocale(event.target.value as StoreLocale)} aria-label={t.language}><option value="en">English</option><option value="zh">中文</option><option value="es">Español</option></select></label>
      </header>

      <div className="checkout-progress" aria-label={`${t.step} ${step} / 3`}>
        <div><span>0{step} / 03</span><strong>{step === 1 ? t.details : step === 2 ? t.shippingMethod : t.review}</strong></div>
        <Progress value={progress} />
      </div>

      <div className="checkout-demo-note"><ShieldCheck aria-hidden="true" /><span>{paymentAvailable ? checkoutCopy.next : t.paused}</span></div>
      {bagRecovered && <p className="store-bag-notice" role="status">{t.recovered}</p>}

      <div className="checkout-layout">
        <section className="checkout-form-panel" aria-labelledby="checkout-title">
          <a href="/" className="checkout-back"><ArrowLeft aria-hidden="true" />{t.backStore}</a>
          <div className="checkout-heading"><p>{t.step} {step}</p><h1 id="checkout-title">{step === 1 ? t.heading1 : step === 2 ? t.heading2 : t.heading3}</h1></div>

          {Object.keys(errors).length > 0 && (
            <div className="checkout-error-summary" role="alert" tabIndex={-1} ref={errorSummaryRef}>
              <strong>{t.checkFields}</strong>
              <p>{t.fieldsRetained}</p>
              <ul>{Object.entries(errors).map(([name, error]) => <li key={name}><a href={`#${name}`}>{t[name as FieldName]}: {error}</a></li>)}</ul>
            </div>
          )}

          {(submissionError || invalidBag) && (
            <div className="checkout-error-summary" role="alert" tabIndex={-1} ref={errorSummaryRef}>
              <strong>{t.failed}</strong>
              <p>{invalidBag ? t.stockChanged : submissionError}</p>
              {invalidBag && <a href="/#products">{t.editBag}</a>}
            </div>
          )}

          {step === 1 && (
            <form className="checkout-form" onSubmit={(event) => { event.preventDefault(); moveForward(); }} noValidate>
              <fieldset><legend>{t.contact}</legend>
                {signedInUser && <p className="store-bag-notice" role="status">{locale === "zh" ? `已登录账户${signedInUser.nickname ? `（${signedInUser.nickname}）` : ""}，此订单将自动关联到「我的订单」。` : locale === "es" ? "Has iniciado sesión; este pedido se guardará en tu cuenta." : `Signed in${signedInUser.nickname ? ` as ${signedInUser.nickname}` : ""}. This order will appear in your account.`}</p>}
                <CheckoutField label={t.email} name="email" type="email" value={fields.email} error={errors.email} autoComplete="email" onChange={updateField} onBlur={onBlur} />
                <label className="checkout-check"><Checkbox checked={marketing} onCheckedChange={(checked) => setMarketing(checked === true)} /><span>{t.marketing}</span></label>
              </fieldset>
              <fieldset><legend>{t.addressTitle}</legend>
                <div className="checkout-field-grid">
                  <CheckoutField label={t.firstName} name="firstName" value={fields.firstName} error={errors.firstName} autoComplete="given-name" onChange={updateField} onBlur={onBlur} />
                  <CheckoutField label={t.lastName} name="lastName" value={fields.lastName} error={errors.lastName} autoComplete="family-name" onChange={updateField} onBlur={onBlur} />
                </div>
                <label className="checkout-field"><span>{t.country}</span><select value={destination} onChange={(event) => { const value = event.target.value as DestinationCode; setDestination(value); writeBrowserValue(DESTINATION_STORAGE_KEY, value); }} autoComplete="country">{Object.entries(destinations).map(([code, names]) => <option value={code} key={code}>{names[locale]}</option>)}</select></label>
                <CheckoutField label={t.address} name="address" value={fields.address} error={errors.address} autoComplete="street-address" onChange={updateField} onBlur={onBlur} />
                <CheckoutField label={t.apartment} name="apartment" value={fields.apartment} error={errors.apartment} autoComplete="address-line2" onChange={updateField} onBlur={onBlur} />
                <div className="checkout-field-grid three">
                  <CheckoutField label={t.city} name="city" value={fields.city} error={errors.city} autoComplete="address-level2" onChange={updateField} onBlur={onBlur} />
                  <CheckoutField label={t.region} name="region" value={fields.region} error={errors.region} autoComplete="address-level1" onChange={updateField} onBlur={onBlur} />
                  <CheckoutField label={t.postal} name="postal" value={fields.postal} error={errors.postal} autoComplete="postal-code" onChange={updateField} onBlur={onBlur} />
                </div>
                <CheckoutField label={t.phone} name="phone" type="tel" value={fields.phone} error={errors.phone} autoComplete="tel" onChange={updateField} onBlur={onBlur} />
                {signedInUser && (
                  <label className="checkout-check">
                    <Checkbox checked={saveAddress} onCheckedChange={(checked) => setSaveAddress(checked === true)} />
                    <span>{locale === "zh" ? "保存为默认收货地址（下次下单自动填写）" : locale === "es" ? "Guardar como dirección de envío predeterminada" : "Save as my default shipping address"}</span>
                  </label>
                )}
              </fieldset>
              <Button type="submit" className="checkout-next" disabled={invalidBag || isSubmitting || shippingUnavailable}>{t.continueShipping}</Button>
            </form>
          )}

          {step === 2 && (
            <div className="checkout-form">
              <RadioGroup value={deliveryMethod} onValueChange={(value) => setDeliveryMethod(value as DeliveryMethod)} className="delivery-options" aria-label={t.shippingMethod}>
                {deliveryOptions.map((option) => { const Icon = option.icon; const quote = quoteResponse?.quotes.find((candidate) => candidate.method === option.id); return (
                  <label className="delivery-option" data-selected={deliveryMethod === option.id} key={option.id}>
                    <RadioGroupItem value={option.id} disabled={!quote?.available} /><Icon aria-hidden="true" /><span><strong>{t[option.id]}</strong><small>{quote?.available ? `${quote.minDays}–${quote.maxDays} ${({en:"business days",zh:"工作日",es:"días hábiles"})[locale]}` : "—"}</small></span><b>{quote?.available && quote.shippingCents !== null ? quote.shippingCents === 0 ? t.free : `$${(quote.shippingCents / 100).toFixed(2)}` : "—"}</b>
                  </label>
                ); })}
              </RadioGroup>
              <p>{t.timingNote}</p>
              <div className="checkout-inline-actions"><Button variant="outline" onClick={() => setStep(1)}>{t.back}</Button><Button className="checkout-next" onClick={moveForward} disabled={invalidBag || shippingUnavailable}>{t.reviewButton}</Button></div>
            </div>
          )}

          {step === 3 && (
            <form className="checkout-form" onSubmit={(event) => { event.preventDefault(); moveForward(); }} noValidate>
              <div className="payment-heading payment-paused"><Clock3 aria-hidden="true" /><div><strong>{paymentAvailable ? checkoutCopy.pay : t.paymentPending}</strong></div><span className="payment-status-pill">{t.noCharge}</span></div>
              <div className="payment-paused-panel">
                <div><ShieldCheck aria-hidden="true" /><span><strong>{t.draft}</strong><small>{t.noCard}</small></span></div>
                <p>{paymentNote}</p>
              </div>
              <div className="checkout-inline-actions"><Button variant="outline" type="button" onClick={() => setStep(2)} disabled={isSubmitting}>{t.back}</Button><Button type="submit" className="checkout-next" disabled={isSubmitting || invalidBag || shippingUnavailable}><LockKeyhole aria-hidden="true" />{isSubmitting ? t.saving : `${t.save} · $${total.toFixed(2)}`}</Button></div>
            </form>
          )}
        </section>

        <aside className="checkout-summary" aria-labelledby="summary-title">
          <div className="summary-heading"><h2 id="summary-title">{t.summary}</h2><a href="/">{t.editBag}</a></div>
          <div className="summary-lines">{cartLines.map((product) => <div className="summary-line" key={product.id}><div className={`summary-media store-product-${product.color}`}><Image src={product.image} alt="" width={160} height={160} /><span>{cart[product.id]}</span></div><div><strong>{product.name}</strong><small>{variantLabel(product.variantAttributes) || product.description[locale]}</small><span>{product.sku}</span></div><b>${(product.price * cart[product.id]).toFixed(2)}</b></div>)}</div>
          <dl className="summary-totals"><div><dt>{t.subtotal}</dt><dd>${subtotal.toFixed(2)}</dd></div><div><dt>{t.shipping}</dt><dd>{shipping === null ? "—" : shipping === 0 ? t.free : `$${shipping.toFixed(2)}`}</dd></div><div><dt>{t.duties}</dt><dd>{t.notCalculated}</dd></div><div className="summary-total"><dt>{t.estimate}</dt><dd><small>USD</small>{shipping === null ? "—" : `$${total.toFixed(2)}`}</dd></div></dl>
          {shippingUnavailable && <div role="status"><p>{!quoteResponse && !quoteError && !tooManyLines ? shippingLoadingText : shippingMessage}</p>{!tooManyLines && (quoteError || quoteResponse) && <Button variant="outline" onClick={retryShipping}>{t.retry}</Button>}</div>}
          <p>{t.dutyNote}</p>
          <div className="summary-trust"><div><LockKeyhole aria-hidden="true" /><span><strong>{t.noCharge}</strong><small>{paymentNote}</small></span></div></div>
        </aside>
      </div>
    </main>
  );
}

function CheckoutField({
  label,
  name,
  value,
  error,
  onChange,
  onBlur,
  ...inputProps
}: {
  label: string;
  name: FieldName;
  value: string;
  error?: string;
  onChange: (name: FieldName, value: string) => void;
  onBlur: (name: FieldName) => void;
} & Omit<ComponentProps<typeof Input>, "name" | "value" | "onChange" | "onBlur">) {
  const errorId = `${name}-error`;
  return (
    <label className="checkout-field" htmlFor={name}>
      <span>{label}</span>
      <Input id={name} name={name} value={value} onChange={(event) => onChange(name, event.target.value)} onBlur={() => onBlur(name)} aria-invalid={Boolean(error)} aria-describedby={error ? errorId : undefined} {...inputProps} />
      <small id={errorId} className="checkout-field-error" aria-live="polite">{error ?? " "}</small>
    </label>
  );
}
