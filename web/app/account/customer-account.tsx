"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { ArrowLeft, Eye, EyeOff, Globe2, LogOut, MapPin, Package, RefreshCw, ShieldCheck, UserRound } from "lucide-react";
import { CheckoutPaymentButton, useCheckoutProviders } from "@/components/stripe-payment-button";
import { useStoreLocale } from "@/hooks/use-storefront";
import { AccountClientError, accountCodeRequest, accountErrorMessage, type AccountMode } from "@/lib/account-client";
import type { OrderStatus } from "@shared/ops-types";
import { destinations, type DestinationCode, type StoreLocale } from "@shared/catalog";
import "./customer-account.css";

type User = { user_id: string; nickname: string | null; email: string | null; backup_email?: string | null; phone: string | null; phone_country_code?: string | null; avatar_url: string | null; has_google?: boolean; has_apple?: boolean };
type Capabilities = { email: boolean; sms: boolean; google: boolean; apple: boolean; password: boolean; direct_register?: boolean; avatar?: boolean };
type Captcha = { captcha_id: string; image: string; expires_in: number };
type Reply<T> = { success: boolean; message?: string; data: T };
type Mode = AccountMode;
type CustomerOrderLine = {
  sku: string; name: string; quantity: number; priceCents: number;
  shippedQuantity: number; claimableQuantity: number;
};
type CustomerAfterSale = {
  id: string; kind: "return" | "refund"; status: string; amountCents: number;
  providerRefundId: string | null; createdAt: string;
};
type CustomerAddressForm = {
  firstName: string; lastName: string; destination: DestinationCode;
  address: string; apartment: string; city: string; region: string; postal: string; phone: string;
};
type CustomerOrder = {
  orderNumber: string; productName: string; amountCents: number; currency: string;
  paymentStatus: "pending" | "paid" | "failed" | "refunded"; status: OrderStatus; progress: number;
  reviewStatus: "unreviewed" | "confirmed" | "cancelled"; customerEmail: string;
  createdAt: string; updatedAt: string;
  shipments: Array<{ carrierName: string; trackingNumber: string; trackingUrl: string | null; status: "shipped" | "transit" | "delivered"; updatedAt: string }>;
  lines?: CustomerOrderLine[];
  afterSales?: CustomerAfterSale[];
};
async function api<T>(path: string, body?: object | FormData, signal?: AbortSignal): Promise<T> {
  const response = await fetch(`/api/account/${path}`, { method: body === undefined ? "GET" : "POST", credentials: "same-origin", cache: "no-store", signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(20000)]) : AbortSignal.timeout(20000),
    headers: body instanceof FormData || body === undefined ? undefined : { "Content-Type": "application/json" }, body: body instanceof FormData ? body : body === undefined ? undefined : JSON.stringify(body) });
  const result = await response.json().catch(() => null) as (Reply<T> & { code?: string }) | null;
  if (!response.ok || !result?.success) throw new AccountClientError(result?.code ?? "account_unavailable", result?.message ?? "Account service is unavailable. Please try again.");
  return result.data;
}

export function CustomerAccount() {
  const [locale, setLocale] = useStoreLocale();
  const tr = (zh: string, en: string, es: string) => locale === "zh" ? zh : locale === "es" ? es : en;
  const [mode, setMode] = useState<Mode>("password");
  const [user, setUser] = useState<User | null>(null);
  const [capabilities, setCapabilities] = useState<Capabilities | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const [notice, setNotice] = useState("");
  const [revision, setRevision] = useState(0);
  const [showPassword, setShowPassword] = useState(false);
  const [account, setAccount] = useState("");
  const [contactKind, setContactKind] = useState<"email" | "phone">("email");
  const [countryCode, setCountryCode] = useState("+1");
  const [password, setPassword] = useState("");
  const [verificationCode, setVerificationCode] = useState("");
  const [captcha, setCaptcha] = useState<Captcha | null>(null);
  const [captchaAnswer, setCaptchaAnswer] = useState("");
  const [cooldown, setCooldown] = useState(0);
  const [nickname, setNickname] = useState("");
  const [signupNickname, setSignupNickname] = useState("");
  const [captchaLoading, setCaptchaLoading] = useState(false);
  const [orders, setOrders] = useState<CustomerOrder[]>([]);
  const [ordersLoading, setOrdersLoading] = useState(false);
  const [ordersError, setOrdersError] = useState("");
  const [ordersRevision, setOrdersRevision] = useState(0);
  const providers = useCheckoutProviders();
  const summary = useRef<HTMLParagraphElement>(null);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    const controller = new AbortController(); setLoading(true); setFailure("");
    Promise.all([api<Capabilities>("config", undefined, controller.signal), api<User>("me", {}, controller.signal).catch(() => null)])
      .then(([config, current]) => { if (!controller.signal.aborted) { setCapabilities(config); setUser(current); setNickname(current?.nickname ?? ""); } })
      .catch(reason => { if (!controller.signal.aborted) { setCapabilities(null); setFailure(reason instanceof Error ? reason.message : "Account unavailable."); } })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [revision]);
  useEffect(() => {
    if (!user) { setOrders([]); setOrdersError(""); return; }
    const controller = new AbortController();
    setOrdersLoading(true); setOrdersError("");
    fetch("/api/v1/account/orders", { cache: "no-store", credentials: "same-origin", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]) })
      .then(async (res) => {
        const data = await res.json().catch(() => null) as { ok?: boolean; orders?: CustomerOrder[]; message?: string } | null;
        if (!res.ok || !data?.ok) throw new Error(data?.message ?? "Unable to load orders.");
        if (!controller.signal.aborted) setOrders(Array.isArray(data.orders) ? data.orders : []);
      })
      .catch((reason: unknown) => {
        if (!controller.signal.aborted) setOrdersError(reason instanceof Error ? reason.message : "Unable to load orders.");
      })
      .finally(() => { if (!controller.signal.aborted) setOrdersLoading(false); });
    return () => controller.abort();
  }, [user, ordersRevision]);
  useEffect(() => { if (failure) summary.current?.focus(); }, [failure]);
  useEffect(() => { if (!cooldown) return; const timer = setTimeout(() => setCooldown(value => Math.max(0, value - 1)), 1000); return () => clearTimeout(timer); }, [cooldown]);
  function clearChallenge() { setCaptcha(null); setCaptchaAnswer(""); }
  function changeMode(next: Mode) { setMode(next); setFailure(""); setNotice(""); setPassword(""); setVerificationCode(""); clearChallenge(); }
  const directRegister = mode === "register" && contactKind === "email" && Boolean(capabilities?.direct_register) && !capabilities?.email;
  const contactSupported = contactKind === "email" ? capabilities?.email : capabilities?.sms;
  const canSubmitWithCaptcha = mode === "password" || directRegister;
  const needsCaptcha = mode === "password" || directRegister || Boolean(contactSupported);
  const enabled = Boolean(capabilities && !loading);
  const fetchCaptcha = useCallback(async (signal?: AbortSignal) => {
    setCaptchaLoading(true);
    try {
      const result = await api<Captcha>("captcha/image", {}, signal);
      if (!result.captcha_id || !/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(result.image) || result.image.length > 500000) throw new Error("Invalid verification image. Please reload.");
      if (mounted.current && !signal?.aborted) { setCaptcha(result); setCaptchaAnswer(""); }
    } catch (reason) {
      if (mounted.current && !signal?.aborted) setFailure(accountErrorMessage(reason, locale));
    } finally {
      if (mounted.current && !signal?.aborted) setCaptchaLoading(false);
    }
  }, [locale]);
  useEffect(() => {
    if (!capabilities || user || loading || !needsCaptcha || captcha) return;
    const controller = new AbortController();
    void fetchCaptcha(controller.signal);
    return () => controller.abort();
  }, [capabilities, user, loading, needsCaptcha, captcha, fetchCaptcha]);
  async function run(work: () => Promise<void>) {
    if (busy) return;
    setBusy(true); setFailure(""); setNotice("");
    try { await work(); } catch (reason) { if (mounted.current) setFailure(accountErrorMessage(reason, locale)); }
    finally { if (mounted.current) setBusy(false); }
  }
  async function loadCaptcha() {
    if (busy || captchaLoading) return;
    setFailure("");
    await fetchCaptcha();
  }
  async function verifiedCaptcha() {
    if (!captcha || !captchaAnswer.trim()) throw new Error(tr("请先获取并完成验证码。", "Load and complete the verification image first.", "Carga y completa la imagen de verificación."));
    try { const data = await api<{ captcha_token: string }>("captcha/image/verify", { captcha_id: captcha.captcha_id, code: captchaAnswer.trim() }); if (!data.captcha_token) throw new Error("Verification expired."); return data.captcha_token; }
    finally { clearChallenge(); }
  }
  function contact(): Record<string, string> { return contactKind === "email" ? { email: account.trim() } : { phone: account.trim(), phone_country_code: countryCode.trim() }; }
  async function sendCode() {
    await run(async () => {
      if (!account.trim()) throw new Error(tr("先填写邮箱或手机号。", "Enter your email or phone first.", "Introduce primero tu correo o teléfono."));
      const captcha_token = await verifiedCaptcha();
      const codeRequest = accountCodeRequest(mode, contactKind, contact(), captcha_token);
      await api(codeRequest.path, codeRequest.body);
      setCooldown(60); setNotice(tr("验证码请求已受理，请检查收件箱或短信。", "Code requested. Check your inbox or messages.", "Código solicitado. Revisa el correo o los mensajes."));
    });
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await run(async () => {
      if (mode === "reset") {
        await api("password/reset", { account: account.trim(), code: verificationCode.trim(), new_password: password, phone_country_code: countryCode });
        changeMode("password"); setNotice(tr("密码已重设，请重新登录。", "Password reset. Sign in with your new password.", "Contraseña restablecida. Vuelve a iniciar sesión.")); return;
      }
      if (mode === "password") await api("login/password", { account: account.trim(), password, phone_country_code: countryCode.trim(), captcha_token: await verifiedCaptcha() });
      else if (directRegister) await api("email/register/direct", { email: account.trim(), password, nickname: signupNickname.trim(), captcha_token: await verifiedCaptcha() });
      else if (mode === "register") await api(`${contactKind}/register`, { ...contact(), password, code: verificationCode.trim() });
      else await api(`login/${contactKind}/code`, { ...contact(), code: verificationCode.trim() });
      setPassword(""); setVerificationCode(""); setSignupNickname(""); clearChallenge();
      const current = await api<User>("me", {}); setUser(current); setNickname(current.nickname ?? "");
      setNotice(tr("已登录。", "You are signed in.", "Has iniciado sesión."));
    });
  }
  return <main className="customer-account-shell"><header className="customer-account-header"><a href="/" className="customer-account-back"><ArrowLeft aria-hidden="true" />{tr("继续购物", "Continue shopping", "Seguir comprando")}</a><label><Globe2 aria-hidden="true" /><span className="sr-only">{tr("语言", "Language", "Idioma")}</span><select value={locale} onChange={event => setLocale(event.target.value as typeof locale)} aria-label={tr("语言", "Language", "Idioma")}><option value="en">English</option><option value="zh">简体中文</option><option value="es">Español</option></select></label></header>
    <div className={`customer-account-content ${user ? "signed-in" : ""}`}>
      <section className="customer-account-panel" aria-labelledby="customer-account-title"><div className="customer-account-heading"><UserRound aria-hidden="true" /><div><h1 id="customer-account-title">{user ? tr("我的账户", "Your account", "Tu cuenta") : mode === "register" ? tr("创建账户", "Create an account", "Crear una cuenta") : mode === "reset" ? tr("找回密码", "Reset your password", "Restablecer contraseña") : tr("欢迎回来", "Welcome back", "Te damos la bienvenida")}</h1><p>{user ? tr("管理你的资料和登录安全。", "Manage your profile and sign-in security.", "Gestiona tu perfil y la seguridad de acceso.") : tr("登录后管理账户，购物袋中的商品会保留。", "Sign in to manage your account. Your shopping bag stays as it is.", "Accede a tu cuenta. Tu bolsa de compra se conserva.")}</p></div></div>
        {loading && <p role="status">{tr("正在连接账号服务…", "Connecting to account service…", "Conectando con el servicio de cuentas…")}</p>}
        {failure && <p className="customer-account-feedback error" ref={summary} tabIndex={-1} role="alert">{failure}</p>}
        {notice && <p className="customer-account-feedback success" role="status">{notice}</p>}
        {!loading && !capabilities && <div className="customer-account-unavailable"><h2>{tr("账号服务暂不可用", "Accounts are temporarily unavailable", "Las cuentas no están disponibles")}</h2><p>{tr("商城浏览和购物袋仍可使用。请稍后重试。", "You can still browse and use your shopping bag. Please try again later.", "Puedes seguir navegando y usar la bolsa. Inténtalo más tarde.")}</p><button type="button" className="customer-account-secondary" onClick={() => setRevision(value => value + 1)}><RefreshCw aria-hidden="true" />{tr("重新连接", "Reconnect", "Reconectar")}</button></div>}
        {capabilities && !user && <>
          <nav className="customer-account-tabs" aria-label={tr("登录方式", "Sign-in method", "Método de acceso")}><button type="button" disabled={busy} aria-current={mode === "password" ? "page" : undefined} onClick={() => changeMode("password")}>{tr("密码登录", "Password", "Contraseña")}</button><button type="button" disabled={busy} aria-current={mode === "code" ? "page" : undefined} onClick={() => changeMode("code")}>{tr("验证码登录", "Verification code", "Código")}</button></nav>
          <form onSubmit={submit} className="customer-account-form"><fieldset disabled={!enabled || busy}>
            {mode !== "password" && <label>{tr("联系方式", "Contact method", "Método de contacto")}<select value={contactKind} onChange={event => { setContactKind(event.target.value as "email" | "phone"); setAccount(""); setVerificationCode(""); clearChallenge(); }}><option value="email">{tr("邮箱", "Email", "Correo")}</option><option value="phone">{tr("手机号", "Phone", "Teléfono")}</option></select></label>}
            <label>{mode === "password" ? tr("邮箱或手机号", "Email or phone", "Correo o teléfono") : contactKind === "email" ? tr("邮箱", "Email", "Correo") : tr("手机号", "Phone number", "Número de teléfono")}<input type={mode !== "password" && contactKind === "email" ? "email" : "text"} name="account" autoComplete={mode === "password" ? "username" : contactKind === "email" ? "email" : "tel-national"} required maxLength={320} value={account} onChange={event => { setAccount(event.target.value); setVerificationCode(""); }} /></label>
            {(contactKind === "phone" || (mode === "password" && account && !account.includes("@"))) && <label>{tr("国家电话区号", "Country calling code", "Prefijo del país")}<input name="phone_country_code" autoComplete="tel-country-code" value={countryCode} onChange={event => setCountryCode(event.target.value)} pattern="\+?[0-9]{1,4}" required maxLength={5} placeholder="+1" /></label>}
            {mode !== "code" && <label>{mode === "password" ? tr("密码", "Password", "Contraseña") : tr("新密码", "New password", "Nueva contraseña")}<span className="customer-password-control"><input name="password" type={showPassword ? "text" : "password"} autoComplete={mode === "password" ? "current-password" : "new-password"} minLength={mode === "password" ? 1 : 8} maxLength={72} required value={password} onChange={event => setPassword(event.target.value)} /><button type="button" onClick={() => setShowPassword(value => !value)} aria-label={showPassword ? tr("隐藏密码", "Hide password", "Ocultar contraseña") : tr("显示密码", "Show password", "Mostrar contraseña")}>{showPassword ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}</button></span></label>}
            {directRegister && <label>{tr("昵称（可选）", "Display name (optional)", "Nombre visible (opcional)")}<input name="signup_nickname" autoComplete="nickname" maxLength={100} value={signupNickname} onChange={event => setSignupNickname(event.target.value)} /></label>}
            {directRegister && <p className="customer-account-feedback" role="note">{tr("当前使用邮箱 + 密码直接注册（暂未开通邮件验证码，请妥善保管密码）。", "Register directly with your email and password. Keep your password safe while email recovery is not yet configured.", "Regístrate directamente con correo y contraseña. Guarda bien tu contraseña mientras el correo no esté configurado.")}</p>}
            {mode !== "password" && !directRegister && <><label>{tr("收到的验证码", "Verification code", "Código de verificación")}<input name="code" autoComplete="one-time-code" inputMode="numeric" value={verificationCode} required pattern="[0-9]{4,8}" maxLength={8} onChange={event => setVerificationCode(event.target.value)} /></label>{!contactSupported && <p className="customer-account-feedback" role="note">{contactKind === "email" ? tr("邮件发送服务尚未配置，暂不能接收验证码或找回密码。", "Email delivery is not configured. Email codes and password recovery are unavailable.", "El correo no está configurado. Los códigos y la recuperación no están disponibles.") : tr("短信服务尚未配置，请使用邮箱或密码登录。", "SMS is not configured. Use email or password sign-in.", "SMS no está configurado. Usa correo o contraseña.")}</p>}</>}
            <div className="customer-captcha"><button type="button" className="customer-account-secondary" onClick={loadCaptcha} disabled={captchaLoading || !needsCaptcha}>{captchaLoading ? tr("正在加载验证图片…", "Loading image…", "Cargando imagen…") : captcha ? tr("更换验证图片", "New verification image", "Nueva imagen") : tr("获取验证图片", "Load verification image", "Cargar imagen")}</button>{captcha && <><img src={captcha.image} alt={tr("输入图片中显示的字符", "Enter the characters shown in the image", "Introduce los caracteres de la imagen")} title={tr("点击更换图片", "Click to reload", "Pulsa para cambiar")} width={180} height={60} onClick={() => void loadCaptcha()} /><label>{tr("图片验证码", "Image verification code", "Código de la imagen")}<input name="captcha_answer" autoComplete="off" value={captchaAnswer} maxLength={16} onChange={event => setCaptchaAnswer(event.target.value)} /></label></>}</div>
            {mode !== "password" && !directRegister && <button type="button" className="customer-account-secondary" onClick={sendCode} disabled={!contactSupported || !captcha || !captchaAnswer || cooldown > 0}>{cooldown > 0 ? `${cooldown}s` : tr("发送验证码", "Send code", "Enviar código")}</button>}
            <button className="customer-account-primary" type="submit" disabled={canSubmitWithCaptcha ? !captcha || !captchaAnswer : !contactSupported}>{busy ? tr("处理中…", "Working…", "Procesando…") : mode === "register" ? tr("创建账户", "Create account", "Crear cuenta") : mode === "reset" ? tr("重设密码", "Reset password", "Restablecer contraseña") : tr("登录", "Sign in", "Iniciar sesión")}</button>
          </fieldset></form>
          <div className="customer-account-links"><button type="button" disabled={busy} onClick={() => changeMode(mode === "register" ? "password" : "register")}>{mode === "register" ? tr("已有账户？去登录", "Already have an account? Sign in", "¿Ya tienes cuenta? Inicia sesión") : tr("新用户？创建账户", "New here? Create an account", "¿Eres nuevo? Crea una cuenta")}</button><button type="button" disabled={busy} onClick={() => changeMode("reset")}>{tr("忘记密码", "Forgot password?", "¿Olvidaste la contraseña?")}</button></div>
          <div className="customer-account-social"><p>{tr("或使用第三方账户", "Or use a connected provider", "O usa un proveedor conectado")}</p>{(["google", "apple"] as const).map(provider => capabilities[provider] ? <a key={provider} className="customer-account-secondary" href={`/api/account/${provider}/login`}>{provider === "google" ? "Google" : "Apple"}</a> : <span key={provider} className="customer-account-provider-disabled">{provider === "google" ? "Google" : "Apple"} · {tr("未配置", "Not configured", "No configurado")}</span>)}</div>
        </>}
        {capabilities && user && <><dl className="customer-account-facts"><dt>{tr("账户编号", "Account ID", "ID de cuenta")}</dt><dd>{user.user_id}</dd><dt>{tr("邮箱", "Email", "Correo")}</dt><dd>{user.email || "—"}</dd><dt>{tr("手机号", "Phone", "Teléfono")}</dt><dd>{`${user.phone_country_code ?? ""} ${user.phone ?? "—"}`}</dd><dt>{tr("第三方账户", "Connected providers", "Proveedores conectados")}</dt><dd>{[user.has_google ? "Google" : "", user.has_apple ? "Apple" : ""].filter(Boolean).join(", ") || "—"}</dd></dl>
          <form className="customer-account-form" onSubmit={event => { event.preventDefault(); void run(async () => { await api("nickname", { nickname }); setUser({ ...user, nickname }); setNotice(tr("昵称已保存。", "Name saved.", "Nombre guardado.")); }); }}><fieldset disabled={busy}><label>{tr("昵称", "Display name", "Nombre visible")}<input autoComplete="nickname" name="nickname" value={nickname} maxLength={100} required onChange={event => setNickname(event.target.value)} /></label><button className="customer-account-primary" type="submit">{tr("保存昵称", "Save name", "Guardar nombre")}</button></fieldset></form>
          <section className="customer-account-avatar"><h2>{tr("头像", "Profile photo", "Foto de perfil")}</h2>{/^\/api\/account\/avatar\/files\/[a-f0-9]{32}\.webp$/.test(user.avatar_url ?? "") && <img src={user.avatar_url!} width={80} height={80} alt={tr("当前头像", "Current profile photo", "Foto actual")} />}{capabilities.avatar === false && <p>{tr("头像存储尚未配置。", "Profile photo storage is not configured.", "El almacenamiento de fotos no está configurado.")}</p>}<label>{tr("上传 JPEG、PNG 或 WebP，最大 5 MB", "Upload JPEG, PNG or WebP, up to 5 MB", "Sube JPEG, PNG o WebP, hasta 5 MB")}<input type="file" accept="image/jpeg,image/png,image/webp" disabled={busy || capabilities.avatar === false} onChange={event => { const file = event.target.files?.[0]; event.target.value = ""; if (!file) return; void run(async () => { if (file.size > 5 * 1024 * 1024) throw new Error("Maximum image size is 5 MB."); const data = new FormData(); data.set("avatar", file); const result = await api<{ avatar_url: string }>("avatar", data); setUser({ ...user, avatar_url: result.avatar_url }); setNotice(tr("头像已更新。", "Profile photo updated.", "Foto actualizada.")); }); }} /></label></section>
          <CustomerAddressSection locale={locale} />
          <CustomerOrdersSection orders={orders} loading={ordersLoading} error={ordersError} locale={locale} providers={providers} onRefresh={() => setOrdersRevision(v => v + 1)} />
          <PasswordChange disabled={busy} locale={locale} run={run} onSaved={() => { setUser(null); setNotice(tr("密码已修改，所有旧会话已失效，请重新登录。", "Password changed. Previous sessions expired; sign in again.", "Contraseña cambiada. Las sesiones anteriores caducaron; vuelve a iniciar sesión.")); }} />
          <div className="customer-account-links"><a href="/track">{tr("查询订单", "Track an order", "Seguir un pedido")}</a><button type="button" disabled={busy} onClick={() => void run(async () => { await api("logout", {}); setUser(null); clearChallenge(); setNotice(tr("已退出登录。", "You are signed out.", "Has cerrado sesión.")); })}><LogOut aria-hidden="true" />{tr("退出登录", "Sign out", "Cerrar sesión")}</button></div>
        </>}
        <p className="customer-account-privacy"><ShieldCheck aria-hidden="true" />{tr("账号登录与后台管理员权限相互独立。", "Customer sign-in does not grant administrator access.", "Iniciar sesión como cliente no concede acceso de administrador.")}</p>
      </section>
    </div></main>;
}

function CustomerAddressSection({ locale }: { locale: StoreLocale }) {
  const tr = (zh: string, en: string, es: string) => locale === "zh" ? zh : locale === "es" ? es : en;
  const [form, setForm] = useState<CustomerAddressForm>({
    firstName: "", lastName: "", destination: "US", address: "", apartment: "", city: "", region: "", postal: "", phone: "",
  });
  const [loaded, setLoaded] = useState(false);
  const [hasSaved, setHasSaved] = useState(false);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/v1/account/address", { cache: "no-store", credentials: "same-origin", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]) })
      .then(async (res) => {
        if (!res.ok) return;
        const body = await res.json().catch(() => null) as { ok?: boolean; address?: Partial<CustomerAddressForm> | null } | null;
        if (controller.signal.aborted || !body?.ok) return;
        if (body.address) {
          setHasSaved(true);
          setForm({
            firstName: body.address.firstName ?? "",
            lastName: body.address.lastName ?? "",
            destination: (body.address.destination && Object.hasOwn(destinations, body.address.destination) ? body.address.destination : "US") as DestinationCode,
            address: body.address.address ?? "",
            apartment: body.address.apartment ?? "",
            city: body.address.city ?? "",
            region: body.address.region ?? "",
            postal: body.address.postal ?? "",
            phone: body.address.phone ?? "",
          });
        }
      })
      .catch(() => {})
      .finally(() => { if (!controller.signal.aborted) setLoaded(true); });
    return () => controller.abort();
  }, []);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    setSaving(true); setFeedback(null);
    try {
      const res = await fetch("/api/v1/account/address", {
        method: "PUT", credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(form),
      });
      const body = await res.json().catch(() => null) as { ok?: boolean; message?: string } | null;
      if (!res.ok || !body?.ok) throw new Error(body?.message ?? tr("保存地址失败，请检查必填字段。", "Could not save address. Please check required fields.", "No se pudo guardar la dirección."));
      setHasSaved(true);
      setFeedback({ kind: "ok", text: tr("默认收货地址已保存，下次结账会自动填充。", "Default shipping address saved for future checkouts.", "Dirección predeterminada guardada.") });
    } catch (reason) {
      setFeedback({ kind: "err", text: reason instanceof Error ? reason.message : tr("保存失败", "Save failed", "Error al guardar") });
    } finally {
      setSaving(false);
    }
  }

  return <details className="customer-account-address">
    <summary><MapPin aria-hidden="true" /><span>{tr("默认收货地址", "Default shipping address", "Dirección de envío predeterminada")}</span>{loaded && hasSaved && <small>{form.city}, {destinations[form.destination][locale]}</small>}</summary>
    {feedback && <p className={`customer-account-feedback ${feedback.kind === "ok" ? "success" : "error"}`} role="status">{feedback.text}</p>}
    <form className="customer-account-form" onSubmit={save}>
      <fieldset disabled={saving}>
        <div className="customer-address-grid">
          <label>{tr("名", "First name", "Nombre")}<input required maxLength={80} value={form.firstName} onChange={e => setForm({ ...form, firstName: e.target.value })} /></label>
          <label>{tr("姓", "Last name", "Apellido")}<input required maxLength={80} value={form.lastName} onChange={e => setForm({ ...form, lastName: e.target.value })} /></label>
        </div>
        <label>{tr("国家/地区", "Country / Region", "País")}<select value={form.destination} onChange={e => setForm({ ...form, destination: e.target.value as DestinationCode })}>{Object.entries(destinations).map(([code, names]) => <option key={code} value={code}>{names[locale]}</option>)}</select></label>
        <label>{tr("街道地址", "Street address", "Dirección")}<input required minLength={3} maxLength={180} value={form.address} onChange={e => setForm({ ...form, address: e.target.value })} /></label>
        <label>{tr("门牌/公寓（可选）", "Apartment / Suite (optional)", "Piso / Puerta (opcional)")}<input maxLength={80} value={form.apartment} onChange={e => setForm({ ...form, apartment: e.target.value })} /></label>
        <div className="customer-address-grid">
          <label>{tr("城市", "City", "Ciudad")}<input required maxLength={100} value={form.city} onChange={e => setForm({ ...form, city: e.target.value })} /></label>
          <label>{tr("州/省（可选）", "State / Province", "Estado / Provincia")}<input maxLength={100} value={form.region} onChange={e => setForm({ ...form, region: e.target.value })} /></label>
        </div>
        <div className="customer-address-grid">
          <label>{tr("邮编", "Postal code", "Código postal")}<input required minLength={3} maxLength={20} value={form.postal} onChange={e => setForm({ ...form, postal: e.target.value })} /></label>
          <label>{tr("联系电话", "Phone", "Teléfono")}<input required minLength={7} maxLength={30} value={form.phone} onChange={e => setForm({ ...form, phone: e.target.value })} /></label>
        </div>
        <button className="customer-account-primary" type="submit">{saving ? tr("保存中…", "Saving…", "Guardando…") : tr("保存默认地址", "Save address", "Guardar dirección")}</button>
      </fieldset>
    </form>
  </details>;
}

function CustomerOrdersSection({ orders, loading, error, locale, providers, onRefresh }: {
  orders: CustomerOrder[]; loading: boolean; error: string; locale: StoreLocale;
  providers: Array<"stripe" | "waffo">; onRefresh: () => void;
}) {
  const tr = (zh: string, en: string, es: string) => locale === "zh" ? zh : locale === "es" ? es : en;
  const [confirmCancel, setConfirmCancel] = useState<string | null>(null);
  const [openAfterSale, setOpenAfterSale] = useState<string | null>(null);
  const [afterSaleKind, setAfterSaleKind] = useState<"return" | "refund">("return");
  const [afterSaleReason, setAfterSaleReason] = useState("");
  const [actionBusy, setActionBusy] = useState(false);
  const [actionMsg, setActionMsg] = useState<{ order: string; kind: "ok" | "err"; text: string } | null>(null);

  const statusLabels: Record<OrderStatus, [string, string, string]> = {
    payment_pending: ["待付款", "Payment pending", "Pago pendiente"],
    purchase: ["采购中", "Sourcing", "Abastecimiento"],
    packing: ["打包中", "Packing", "Preparación"],
    handoff: ["货代交接", "Forwarder handoff", "Entrega al transportista"],
    transit: ["国际运输", "In transit", "En tránsito"],
    delivered: ["已送达", "Delivered", "Entregado"],
  };
  const afterSaleStatusLabel = (status: string) => ({
    requested: tr("已提交待审", "Requested", "Solicitado"),
    approved: tr("已审核通过", "Approved", "Aprobado"),
    rejected: tr("已驳回", "Rejected", "Rechazado"),
    received: tr("已收到退货", "Return received", "Recibido"),
    refund_pending: tr("待原路退款", "Refund queued", "Reembolso pendiente"),
    closed: tr("已结案", "Completed", "Cerrado"),
  })[status] ?? status;
  const idx = locale === "zh" ? 0 : locale === "es" ? 2 : 1;

  async function cancelOrder(orderNumber: string) {
    if (actionBusy) return;
    setActionBusy(true); setActionMsg(null);
    try {
      const res = await fetch(`/api/v1/account/orders/${encodeURIComponent(orderNumber)}`, {
        method: "POST", credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "cancel" }),
      });
      const body = await res.json().catch(() => null) as { ok?: boolean; message?: string } | null;
      if (!res.ok || !body?.ok) throw new Error(body?.message ?? tr("取消订单失败。", "Could not cancel order.", "No se pudo cancelar el pedido."));
      setConfirmCancel(null);
      setActionMsg({ order: orderNumber, kind: "ok", text: tr("订单已取消。", "Order cancelled.", "Pedido cancelado.") });
      onRefresh();
    } catch (reason) {
      setActionMsg({ order: orderNumber, kind: "err", text: reason instanceof Error ? reason.message : tr("操作失败", "Action failed", "Error") });
    } finally {
      setActionBusy(false);
    }
  }

  async function submitAfterSale(event: FormEvent<HTMLFormElement>, order: CustomerOrder) {
    event.preventDefault();
    if (actionBusy) return;
    const claimable = (order.lines ?? []).filter((line) => line.claimableQuantity > 0);
    if (!claimable.length) return;
    const itemTotal = claimable.reduce((sum, line) => sum + line.priceCents * line.claimableQuantity, 0);
    const remainingOrderBalance = Math.max(0, order.amountCents - (order.afterSales ?? []).filter(c => c.status !== "rejected").reduce((sum, c) => sum + c.amountCents, 0));
    const amountCents = Math.min(itemTotal, remainingOrderBalance);
    setActionBusy(true); setActionMsg(null);
    try {
      const res = await fetch(`/api/v1/account/orders/${encodeURIComponent(order.orderNumber)}`, {
        method: "POST", credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "after_sale",
          kind: afterSaleKind,
          reason: afterSaleReason.trim(),
          lines: claimable.map((line) => ({ sku: line.sku, quantity: line.claimableQuantity })),
          amountCents,
        }),
      });
      const body = await res.json().catch(() => null) as { ok?: boolean; message?: string } | null;
      if (!res.ok || !body?.ok) throw new Error(body?.message ?? tr("提交售后失败。", "Could not submit after-sale request.", "No se pudo enviar la solicitud."));
      setOpenAfterSale(null); setAfterSaleReason("");
      setActionMsg({ order: order.orderNumber, kind: "ok", text: tr("售后申请已提交，门店运营将尽快审核。", "After-sale request submitted for review.", "Solicitud posventa enviada.") });
      onRefresh();
    } catch (reason) {
      setActionMsg({ order: order.orderNumber, kind: "err", text: reason instanceof Error ? reason.message : tr("操作失败", "Action failed", "Error") });
    } finally {
      setActionBusy(false);
    }
  }

  return <section className="customer-account-orders" aria-labelledby="customer-orders-title">
    <div className="customer-orders-head">
      <h2 id="customer-orders-title"><Package aria-hidden="true" />{tr("我的订单", "Your orders", "Tus pedidos")}</h2>
      <button type="button" className="customer-account-secondary" onClick={onRefresh} disabled={loading}><RefreshCw aria-hidden="true" />{tr("刷新", "Refresh", "Actualizar")}</button>
    </div>
    {loading && <p role="status">{tr("正在读取订单…", "Loading orders…", "Cargando pedidos…")}</p>}
    {error && <p className="customer-account-feedback error" role="alert">{error}</p>}
    {!loading && !error && !orders.length && <p className="customer-orders-empty">{tr("暂无关联到此账户的订单。登录后提交的订单会自动显示在这里；游客订单仍可用订单号与邮箱查询。", "No orders linked to this account yet. Orders placed while signed in appear here automatically; guest orders remain searchable via order lookup.", "Aún no hay pedidos vinculados a esta cuenta. Los pedidos realizados tras iniciar sesión aparecerán aquí.")}</p>}
    {orders.map(order => {
      const cancelled = order.reviewStatus === "cancelled";
      const refunded = order.paymentStatus === "refunded";
      const claimableLines = (order.lines ?? []).filter((line) => line.claimableQuantity > 0);
      const total = new Intl.NumberFormat(locale === "zh" ? "zh-CN" : locale === "es" ? "es-ES" : "en-US", { style: "currency", currency: order.currency || "USD" }).format(order.amountCents / 100);
      return <article className="customer-order-card" key={order.orderNumber}>
        <div className="customer-order-top">
          <strong>{order.orderNumber}</strong>
          <span className={`customer-order-badge ${cancelled ? "cancelled" : refunded ? "cancelled" : order.paymentStatus === "paid" ? "paid" : "pending"}`}>
            {cancelled ? tr("已取消", "Cancelled", "Cancelado") : refunded ? tr("已退款", "Refunded", "Reembolsado") : statusLabels[order.status]?.[idx] ?? order.status}
          </span>
        </div>
        <p className="customer-order-title">{order.productName}</p>
        <p className="customer-order-meta"><strong>{total}</strong> · {new Intl.DateTimeFormat(locale === "zh" ? "zh-CN" : locale === "es" ? "es-ES" : "en-US", { dateStyle: "medium", timeStyle: "short" }).format(new Date(order.createdAt))}</p>
        {!!order.shipments.length && <div className="customer-order-shipments">
          {order.shipments.map(s => <div key={`${s.carrierName}:${s.trackingNumber}`}>
            <span>{s.carrierName} · {s.trackingNumber}</span>
            {s.trackingUrl && <a href={s.trackingUrl} target="_blank" rel="noopener noreferrer">{tr("查看物流", "Track parcel", "Seguir paquete")}</a>}
          </div>)}
        </div>}
        {!!order.afterSales?.length && <div className="customer-order-aftersales">
          {order.afterSales.map(c => <div key={c.id}>
            <span>{c.kind === "return" ? tr("退货", "Return", "Devolución") : tr("退款", "Refund", "Reembolso")} · ${(c.amountCents / 100).toFixed(2)} USD</span>
            <strong>{afterSaleStatusLabel(c.status)}{c.providerRefundId ? ` (${c.providerRefundId})` : ""}</strong>
          </div>)}
        </div>}
        {actionMsg?.order === order.orderNumber && <p className={`customer-account-feedback ${actionMsg.kind === "ok" ? "success" : "error"}`} role="status">{actionMsg.text}</p>}
        <div className="customer-order-actions">
          {!cancelled && order.paymentStatus === "pending" && order.customerEmail && providers.map(provider => (
            <CheckoutPaymentButton key={provider + order.orderNumber} provider={provider} orderNumber={order.orderNumber} email={order.customerEmail} locale={locale} />
          ))}
          <a className="customer-account-secondary" href={`/track?order=${encodeURIComponent(order.orderNumber)}`}>{tr("订单详情", "Order details", "Ver pedido")}</a>
          {!cancelled && order.paymentStatus === "pending" && (
            confirmCancel === order.orderNumber
              ? <button type="button" className="customer-account-danger" disabled={actionBusy} onClick={() => void cancelOrder(order.orderNumber)}>{tr("确认取消", "Confirm cancel", "Confirmar cancelación")}</button>
              : <button type="button" className="customer-account-secondary" disabled={actionBusy} onClick={() => setConfirmCancel(order.orderNumber)}>{tr("取消订单", "Cancel order", "Cancelar pedido")}</button>
          )}
          {!cancelled && order.paymentStatus === "paid" && claimableLines.length > 0 && (
            <button type="button" className="customer-account-secondary" disabled={actionBusy} onClick={() => { setOpenAfterSale(openAfterSale === order.orderNumber ? null : order.orderNumber); setAfterSaleReason(""); }}>
              {tr("申请售后", "Request return / refund", "Solicitar devolución")}
            </button>
          )}
        </div>
        {openAfterSale === order.orderNumber && claimableLines.length > 0 && (
          <form className="customer-aftersale-form" onSubmit={(e) => void submitAfterSale(e, order)}>
            <label>{tr("售后类型", "Request type", "Tipo")}
              <select value={afterSaleKind} onChange={e => setAfterSaleKind(e.target.value as "return" | "refund")}>
                <option value="return">{tr("退货退款", "Return & refund", "Devolución y reembolso")}</option>
                <option value="refund">{tr("仅退款", "Refund only", "Solo reembolso")}</option>
              </select>
            </label>
            <p className="customer-orders-empty">{tr("申请范围：", "Items included: ", "Artículos: ")}{claimableLines.map(l => `${l.name} × ${l.claimableQuantity}`).join("、")}</p>
            <label>{tr("申请说明（至少 3 个字）", "Reason (min 3 characters)", "Motivo (mín. 3 caracteres)")}
              <input required minLength={3} maxLength={500} value={afterSaleReason} onChange={e => setAfterSaleReason(e.target.value)} placeholder={tr("例如：商品破损或尺码不合", "e.g., Damaged item or wrong size", "Ej.: Artículo dañado")} />
            </label>
            <div className="customer-order-actions">
              <button type="submit" className="customer-account-primary" disabled={actionBusy}>{actionBusy ? tr("提交中…", "Submitting…", "Enviando…") : tr("提交售后申请", "Submit request", "Enviar solicitud")}</button>
              <button type="button" className="customer-account-secondary" onClick={() => setOpenAfterSale(null)}>{tr("关闭", "Close", "Cerrar")}</button>
            </div>
          </form>
        )}
      </article>;
    })}
  </section>;
}

function PasswordChange({ disabled, locale, run, onSaved }: { disabled: boolean; locale: string; run: (work: () => Promise<void>) => Promise<void>; onSaved: () => void }) {
  const zh = locale === "zh", es = locale === "es";
  const [oldPassword, setOldPassword] = useState(""); const [nextPassword, setNextPassword] = useState("");
  return <details className="customer-account-security"><summary>{zh ? "修改密码" : es ? "Cambiar contraseña" : "Change password"}</summary><form className="customer-account-form" onSubmit={event => { event.preventDefault(); void run(async () => { await api("password/change", { old_password: oldPassword, new_password: nextPassword }); setOldPassword(""); setNextPassword(""); onSaved(); }); }}><fieldset disabled={disabled}><label>{zh ? "当前密码" : es ? "Contraseña actual" : "Current password"}<input type="password" autoComplete="current-password" required maxLength={72} value={oldPassword} onChange={event => setOldPassword(event.target.value)} /></label><label>{zh ? "新密码" : es ? "Nueva contraseña" : "New password"}<input type="password" autoComplete="new-password" required minLength={8} maxLength={72} value={nextPassword} onChange={event => setNextPassword(event.target.value)} /></label><p>{zh ? "修改后需要重新登录。第三方登录且未设密码时，请使用验证码找回密码。" : es ? "Vuelve a iniciar sesión después del cambio. Usa la recuperación por código si aún no tienes contraseña." : "Sign in again after changing it. If you have not set a password, use code-based password recovery."}</p><button className="customer-account-primary" type="submit">{zh ? "保存新密码" : es ? "Guardar contraseña" : "Save new password"}</button></fieldset></form></details>;
}
