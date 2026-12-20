"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { ArrowUpRight } from "lucide-react";
import { merchantTypes, onboardingStages, paymentProviders,
  type PaymentProviderId, type PaymentSettings, type PaymentWorkspace } from "@shared/payment-settings";
import "./payment-settings.css";

type Locale = "zh" | "en";
const endpoint = "/api/admin/payments";
const names: Record<PaymentProviderId, string> = { stripe: "Stripe", paypal: "PayPal", airwallex: "Airwallex" };
const details = {
  stripe: {
    zh: "美国 Stripe 账户。启用托管 Checkout 的银行卡支付，并在控制台启用 Apple Pay。",
    en: "US Stripe account with card payments and Apple Pay enabled for hosted Checkout.",
    variables: ["STRIPE_SANDBOX_SECRET_KEY"],
    onboarding: "https://support.stripe.com/questions/requirements-for-having-a-us-stripe-account",
    tests: "https://docs.stripe.com/testing",
  },
  paypal: {
    zh: "PayPal Business 商家账户，PayPal Developer 沙盒应用及独立的测试买家账号。",
    en: "PayPal Business account, a PayPal Developer sandbox app and a separate sandbox buyer.",
    variables: ["PAYPAL_SANDBOX_CLIENT_ID", "PAYPAL_SANDBOX_CLIENT_SECRET"],
    onboarding: "https://www.paypal.com/us/cshelp/article/information-required-to-verify-your-business-on-paypal-help1407",
    tests: "https://developer.paypal.com/tools/sandbox/accounts/",
  },
  airwallex: {
    zh: "美国企业账户、在线收单权限、沙盒账户 ID 和支付 API 权限。在收单后台开启 Apple Pay。",
    en: "US business account with online acquiring, a sandbox account ID and payment API access. Enable Apple Pay in the provider dashboard.",
    variables: ["AIRWALLEX_SANDBOX_CLIENT_ID", "AIRWALLEX_SANDBOX_API_KEY", "AIRWALLEX_SANDBOX_ACCOUNT_ID"],
    onboarding: "https://help.airwallex.com/hc/en-gb/articles/4419267227417-Documents-required-for-companies-in-the-US",
    tests: "https://www.airwallex.com/docs/payments/integration-options/web-checkout/checkout-session/quickstart",
  },
};
function t(locale: Locale, zh: string, en: string) { return locale === "zh" ? zh : en; }

async function paymentRequest(signal: AbortSignal, command?: object) {
  const response = await fetch(endpoint, {
    signal, cache: "no-store", credentials: "same-origin",
    ...(command ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(command) } : {}),
  });
  const data = await response.json().catch(() => null) as {
    ok: boolean; workspace: PaymentWorkspace; checkoutUrl?: string | null; message?: string;
  } | null;
  if (!response.ok || !data?.ok) throw new Error(data?.message ?? "Payment settings could not be loaded.");
  return data;
}

export function PaymentSettingsView({ locale, enabled, revision }: { locale: Locale; enabled: boolean; revision: number }) {
  const [workspace, setWorkspace] = useState<PaymentWorkspace | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState<"save" | PaymentProviderId | null>(null);
  const [links, setLinks] = useState<Partial<Record<PaymentProviderId, string | null>>>({});
  const inFlight = useRef(false);

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]);
    paymentRequest(signal).then(({ workspace }) => {
      if (controller.signal.aborted) return;
      setWorkspace(workspace);
      setError("");
    }).catch((reason: unknown) => {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "Payment settings unavailable.");
    });
    return () => controller.abort();
  }, [enabled, revision]);

  async function update(command: object, operation: "save" | PaymentProviderId) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(operation);
    setError("");
    setNotice("");
    try {
      const result = await paymentRequest(AbortSignal.timeout(60_000), command);
      setWorkspace(result.workspace);
      if (operation === "save") {
        setNotice(t(locale, "已保存支付设置。", "Payment settings saved."));
        setLinks({});
      } else {
        setLinks((current) => ({ ...current, [operation]: result.checkoutUrl }));
        const state = result.workspace.providers[operation].test?.state;
        setNotice(state === "passed"
          ? t(locale, "渠道已确认测试付款。", "The provider confirmed the sandbox payment.")
          : state === "closed"
          ? t(locale, "该次测试已结束，可重新发起。", "This test is closed. You can start another.")
          : t(locale, "请完成渠道页面的测试付款，再回这里核验。", "Complete the hosted sandbox payment and return here to verify."));
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : t(locale, "操作未确认，请重试。", "The operation could not be confirmed. Try again."));
    } finally {
      inFlight.current = false;
      setBusy(null);
    }
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!workspace) return;
    const form = new FormData(event.currentTarget);
    const channels = {} as PaymentSettings["channels"];
    for (const provider of paymentProviders) {
      channels[provider] = {
        sandboxEnabled: form.has(`${provider}-enabled`),
        onboarding: form.get(`${provider}-stage`) as PaymentSettings["channels"][PaymentProviderId]["onboarding"],
      };
    }
    void update({ action: "save", version: workspace.version, settings: {
      merchantType: form.get("merchantType"), preferredProvider: form.get("preferredProvider"), channels,
      stripeLiveEnabled: form.has("stripe-live-enabled"),
      waffoLiveEnabled: form.has("waffo-live-enabled"),
    } }, "save");
  }

  if (!enabled) return null;
  if (!workspace) return <section className="admin-panel">
    {error ? <p role="alert" className="admin-feedback error">{error}</p>
      : <p role="status" className="admin-loading">{t(locale, "正在读取支付设置…", "Loading payment settings…")}</p>}
  </section>;
  const stateLabel = {
    creating: t(locale, "正在创建或待确认", "Creating or unconfirmed"),
    waiting: t(locale, "待完成测试付款", "Awaiting sandbox payment"),
    passed: t(locale, "测试付款已确认", "Sandbox payment confirmed"),
    closed: t(locale, "测试已结束", "Test closed"),
  };
  const stageLabel = [t(locale, "未提交", "Not started"), t(locale, "审核中", "Submitted"), t(locale, "已获批", "Approved")];
  const entityLabel = [t(locale, "待确定", "Undecided"), t(locale, "美国个人 / 独资", "US individual / sole proprietor"), t(locale, "美国公司 / LLC", "US company / LLC")];

  return <div className="payment-settings-layout">
    <section className="admin-panel payment-settings-panel">
      <h2>{t(locale, "收款方案", "Payment configuration")}</h2>
      <form key={`${workspace.version}:${revision}`} onSubmit={save} className="admin-form">
        <fieldset disabled={busy !== null}>
          <label className="admin-field"><span>{t(locale, "计划开户主体", "Merchant type")}</span>
            <select name="merchantType" defaultValue={workspace.settings.merchantType}>
              {merchantTypes.map((item, index) => <option key={item} value={item}>{entityLabel[index]}</option>)}
            </select>
          </label>
          <label className="admin-field"><span>{t(locale, "首选收款渠道", "Preferred provider")}</span>
            <select name="preferredProvider" defaultValue={workspace.settings.preferredProvider}>
              {paymentProviders.map((provider) => <option key={provider} value={provider}>{names[provider]}</option>)}
            </select>
          </label>
          {paymentProviders.map((provider) => <div key={provider} className="payment-channel-config wide">
            <h3>{names[provider]}</h3>
            <label className="admin-check"><input type="checkbox" name={`${provider}-enabled`}
              defaultChecked={workspace.settings.channels[provider].sandboxEnabled} />
              {t(locale, "允许沙盒测试", "Enable sandbox testing")}
            </label>
            <label className="admin-field"><span>{t(locale, `${names[provider]} 申请进度（自行登记）`, `${names[provider]} application status (manual)`)}</span>
              <select name={`${provider}-stage`} defaultValue={workspace.settings.channels[provider].onboarding}>
                {onboardingStages.map((stage, index) => <option key={stage} value={stage}>{stageLabel[index]}</option>)}
              </select>
            </label>
          </div>)}
          <div className="payment-channel-config wide">
            <div className="admin-record-title">
              <h3>{t(locale, "Waffo 正式收款", "Waffo live payments")}</h3>
              {workspace.liveStatus && <span className={`admin-tag ${workspace.liveStatus.waffo.available ? "confirmed" : "pending"}`}>
                {workspace.liveStatus.waffo.available ? t(locale, "商城收银台已就绪", "Live on storefront") : t(locale, "未就绪（检查开关与商城密钥）", "Not live on storefront")}
              </span>}
            </div>
            <label className="admin-check">
              <input type="checkbox" name="waffo-live-enabled" defaultChecked={workspace.settings.waffoLiveEnabled === true} />
              {t(locale, "优先显示 Waffo 托管收银台", "Offer Waffo hosted checkout first")}
            </label>
            <p>{t(locale, "先在商城服务配置已获批商户的正式凭据及 HTTPS 地址。支付方式以 Waffo 为准。关闭后仍核对已有交易。", "Set production credentials and an HTTPS storefront on the web service. Existing payments still reconcile when disabled.")}</p>
            <p className="wide"><code>WAFFO_ENVIRONMENT=PRODUCTION</code> · <code>WAFFO_MERCHANT_ID</code> · <code>WAFFO_API_KEY</code> · <code>WAFFO_PRIVATE_KEY</code> · <code>WAFFO_PUBLIC_KEY</code></p>
            <p className="wide">{t(locale, "付款通知地址", "Notification endpoint")} <code>/api/v1/payments/waffo/webhook</code></p>
          </div>
          <div className="payment-channel-config wide">
            <div className="admin-record-title">
              <h3>{t(locale, "Stripe 正式收款", "Stripe live payments")}</h3>
              {workspace.liveStatus && <span className={`admin-tag ${workspace.liveStatus.stripe.available ? "confirmed" : "pending"}`}>
                {workspace.liveStatus.stripe.available ? t(locale, "商城收银台已就绪", "Live on storefront") : t(locale, "未就绪（检查开关与商城密钥）", "Not live on storefront")}
              </span>}
            </div>
            <label className="admin-check">
              <input type="checkbox" name="stripe-live-enabled" defaultChecked={workspace.settings.stripeLiveEnabled === true} />
              {t(locale, "允许顾客使用银行卡和 Apple Pay 付款", "Allow customers to pay by card and Apple Pay")}
            </label>
            <p>{t(locale, "商城服务需配置正式 Stripe 密钥、回调签名密钥和 HTTPS 商城地址。", "Configure a live Stripe key, a webhook signing secret and the HTTPS storefront origin on the storefront service.")}</p>
            <p className="wide"><code>STRIPE_LIVE_SECRET_KEY</code> · <code>STRIPE_LIVE_WEBHOOK_SECRET</code></p>
            <p className="wide">{t(locale, "Webhook 地址", "Webhook endpoint")} <code>/api/v1/payments/stripe/webhook</code></p>
          </div>
          <button type="submit" className="admin-button primary">
            {busy === "save" ? t(locale, "正在保存…", "Saving…") : t(locale, "保存支付设置", "Save payment settings")}
          </button>
        </fieldset>
      </form>
      {error && <p role="alert" className="admin-feedback error">{error}</p>}
      {notice && <p role="status" className="admin-feedback success">{notice}</p>}
    </section>

    <section className="admin-panel payment-settings-panel">
      <h2>{t(locale, "开户材料", "Application documents")}</h2>
      <ul className="payment-materials">
        <li>{t(locale, "美国个人或独资经营者准备法定姓名、身份证件、SSN 或 ITIN、地址及结算账户资料。Stripe 个人主体要求账户代表为美国个人。", "US individuals or sole proprietors need legal name, ID, SSN or ITIN, address and payout account details. Stripe requires a US individual as the representative.")}</li>
        <li>{t(locale, "美国公司准备注册文件、EIN、经营地址、负责人和受益所有人资料，以及公司结算账户。", "US companies need formation records, EIN, business address, representative and beneficial owner information, and a company payout account.")}</li>
        <li>{t(locale, "准备商城网址、商品和配送说明、退换货政策、客服联系信息。身份证件、税号和银行资料直接交给支付商。", "Prepare your store URL, product and shipping details, returns policy and support contact. Submit identity, tax and banking documents directly to the provider.")}</li>
      </ul>
      <p>{t(locale, "测试凭据仅由服务器环境注入。后台显示所需变量名和配置状态。", "Supply sandbox credentials through the server environment. This page shows variable names and configuration status.")}</p>
      <p><code>PAYMENT_SANDBOX_RETURN_ORIGIN</code>{t(locale, " 可指定 HTTPS 测试回跳地址，默认使用商城地址。", " can specify an HTTPS test return origin, defaulting to the storefront.")}</p>
      {!workspace.returnOriginReady && <p className="admin-feedback error">{t(locale, "缺少有效的 HTTPS 回跳地址。", "An HTTPS return origin is required.")}</p>}
    </section>

    <section className="admin-panel payment-settings-panel">
      <h2>{t(locale, "渠道与沙盒测试", "Providers and sandbox tests")}</h2>
      <p>{t(locale, "每次测试为 US$1.00。测试付款只记入此处，商城订单和库存保持原状态。", "Each test is USD 1.00. Test results are recorded here and leave storefront orders and stock unchanged.")}</p>
      {paymentProviders.map((provider) => {
        const info = workspace.providers[provider];
        const test = info.test;
        const ready = info.configured && workspace.returnOriginReady && workspace.settings.channels[provider].sandboxEnabled;
        const canCheck = test && (test.state === "creating" || test.state === "waiting");
        return <article className="admin-operation-record payment-provider" key={provider}>
          <div className="admin-record-title"><h3>{names[provider]}</h3>
            <span className={`admin-tag ${info.configured ? "confirmed" : "pending"}`}>
              {info.configured ? t(locale, "已检测到沙盒配置", "Sandbox configuration detected") : t(locale, "待配置", "Needs configuration")}
            </span>
          </div>
          <p>{details[provider][locale]}</p>
          <details>
            <summary>{t(locale, "查看所需配置与测试资料", "Required configuration and test materials")}</summary>
            <ul className="payment-materials">{details[provider].variables.map((name) => <li key={name}><code>{name}</code></li>)}</ul>
            <div className="payment-provider-actions">
              <a className="admin-text-link" href={details[provider].onboarding} target="_blank" rel="noopener noreferrer">{t(locale, "官方开户说明", "Official onboarding")}<ArrowUpRight aria-hidden="true" /></a>
              <a className="admin-text-link" href={details[provider].tests} target="_blank" rel="noopener noreferrer">{t(locale, "官方测试资料", "Test instructions")}<ArrowUpRight aria-hidden="true" /></a>
            </div>
          </details>
          {test && <p role="status">{stateLabel[test.state]} <small>{new Date(test.updatedAt).toLocaleString(locale === "zh" ? "zh-CN" : "en-US")}</small></p>}
          <div className="payment-provider-actions">
            <button type="button" className="admin-button primary" disabled={!ready || busy !== null}
              onClick={() => void update({ action: "start", provider }, provider)}>
              {busy === provider ? t(locale, "处理中…", "Working…") : canCheck ? t(locale, "恢复测试链接", "Resume sandbox checkout") : t(locale, "开始测试", "Start sandbox test")}
            </button>
            {canCheck && <button type="button" className="admin-button" disabled={!ready || busy !== null}
              onClick={() => void update({ action: "check", provider }, provider)}>
              {provider === "paypal" ? t(locale, "核验并完成测试", "Verify and complete test") : t(locale, "核验测试结果", "Verify test payment")}
            </button>}
            {links[provider] && <a className="admin-button" href={links[provider] ?? undefined} target="_blank" rel="noopener noreferrer">
              {t(locale, "打开沙盒收银台", "Open sandbox checkout")}<ArrowUpRight aria-hidden="true" />
            </a>}
          </div>
        </article>;
      })}
    </section>
  </div>;
}
