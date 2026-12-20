"use client";

import { ArrowLeft, Globe2, Mail, PackageCheck, ShieldCheck } from "lucide-react";
import { brandChinese, brandEnglish, brandName } from "@shared/brand";
import type { StoreLocale } from "@shared/catalog";
import { useStoreLocale } from "@/hooks/use-storefront";

export type PolicySlug = "shipping-policy" | "returns" | "privacy" | "terms" | "contact";

type PolicySection = { heading: string; paragraphs: string[] };
type PolicyDoc = { title: string; subtitle: string; updated: string; sections: PolicySection[] };

const navLinks: Record<StoreLocale, { slug: PolicySlug; label: string }[]> = {
  en: [
    { slug: "shipping-policy", label: "Shipping Policy" },
    { slug: "returns", label: "Returns & Refunds" },
    { slug: "privacy", label: "Privacy Policy" },
    { slug: "terms", label: "Terms of Service" },
    { slug: "contact", label: "Contact" },
  ],
  zh: [
    { slug: "shipping-policy", label: "配送政策" },
    { slug: "returns", label: "退换与退款" },
    { slug: "privacy", label: "隐私政策" },
    { slug: "terms", label: "服务条款" },
    { slug: "contact", label: "联系我们" },
  ],
  es: [
    { slug: "shipping-policy", label: "Envíos" },
    { slug: "returns", label: "Devoluciones" },
    { slug: "privacy", label: "Privacidad" },
    { slug: "terms", label: "Términos" },
    { slug: "contact", label: "Contacto" },
  ],
};

function buildPolicy(slug: PolicySlug, locale: StoreLocale, supportEmail: string | null): PolicyDoc {
  const contactLine = {
    en: supportEmail
      ? `Customer support email: ${supportEmail}. Include your order number (MW-...) and the email used at checkout so we can verify your request.`
      : `Use your order number (MW-...) on the Track Order page or sign in to My Account to review order status and submit after-sale requests.`,
    zh: supportEmail
      ? `客服邮箱：${supportEmail}。联系时请附带订单号（MW-...）与下单邮箱，便于核实订单。`
      : `请通过「查询购物需求」页面或登录「我的账户」使用订单号（MW-...）查看状态并提交售后申请。`,
    es: supportEmail
      ? `Correo de soporte: ${supportEmail}. Incluye tu número de pedido (MW-...) y el correo usado en el pago para verificar tu solicitud.`
      : `Usa tu número de pedido (MW-...) en la página de seguimiento o inicia sesión en Mi cuenta para consultar el estado y enviar solicitudes posventa.`,
  }[locale];

  if (slug === "shipping-policy") {
    return {
      en: {
        title: "Shipping Policy",
        subtitle: `Supported destinations, USD shipping quotes, dispatch handling and tracking at ${brandEnglish}.`,
        updated: "Policy scope: Cross-border storefront orders",
        sections: [
          {
            heading: "1. Supported Destinations",
            paragraphs: [
              `${brandEnglish} currently supports shipping quotes and checkout for the United States (US), Canada (CA), United Kingdom (GB), Germany (DE), Australia (AU), and France (FR).`,
              "Availability for a specific product or destination is shown on the product page and recalculated against live catalog inventory during checkout.",
            ],
          },
          {
            heading: "2. Pricing, Currency & Duties",
            paragraphs: [
              "All product prices and shipping quotes are denominated in United States Dollars (USD).",
              "Final shipping options (Standard or Express, where enabled for your destination and order weight) are displayed before you submit an order or proceed to payment. Local import duties, VAT or customs clearance fees are not pre-collected at checkout and remain the responsibility of the recipient where applicable.",
            ],
          },
          {
            heading: "3. Order Confirmation & Dispatch",
            paragraphs: [
              "Unpaid shopping requests do not reserve inventory or trigger shipment. Once payment is confirmed by the hosted payment provider, the store team reviews recipient details, reserves inventory, and records carrier tracking numbers upon dispatch.",
              "Orders containing items from different fulfillment routes may ship in separate packages. Every recorded shipment includes its carrier code, tracking number, and official carrier tracking link on the Track Order and My Account pages.",
            ],
          },
        ],
      },
      zh: {
        title: "配送政策",
        subtitle: `${brandName} 跨境商城的配送国家、美元运费计价、发货流程与物流查询说明。`,
        updated: "适用范围：跨境自建站订单",
        sections: [
          {
            heading: "1. 支持配送国家与地区",
            paragraphs: [
              `${brandName} 当前支持配送至美国（US）、加拿大（CA）、英国（GB）、德国（DE）、澳大利亚（AU）和法国（FR）。`,
              "具体商品是否支持发往对应国家，将在商品详情页与结算页按实时配置与库存自动校验。",
            ],
          },
          {
            heading: "2. 标价币种、运费与关税说明",
            paragraphs: [
              "商城所有商品与运费均以美元（USD）标价与结算。",
              "标准配送或加急配送选项及费用会在确认订单与跳转支付前完整展示。进口关税、增值税或目的地清关费用暂未在结算时代收，如产生需由收件人按当地规定承担。",
            ],
          },
          {
            heading: "3. 订单确认与发货追踪",
            paragraphs: [
              "未付款的购物需求不会锁定库存，也不会安排发货。在线支付成功并经支付服务商确认后，门店团队会核对收件信息、锁定库存并按实发货。",
              "若同一订单包含不同履约渠道的商品，可能会分包裹发出。每个包裹发货后，均可在「查询购物需求」或「我的账户」中查看承运商、运单号及官方追踪链接。",
            ],
          },
        ],
      },
      es: {
        title: "Política de Envíos",
        subtitle: `Destinos admitidos, tarifas en USD, procesamiento y seguimiento en ${brandEnglish}.`,
        updated: "Alcance: Pedidos internacionales de la tienda",
        sections: [
          {
            heading: "1. Destinos admitidos",
            paragraphs: [
              `${brandEnglish} ofrece envío a Estados Unidos (US), Canadá (CA), Reino Unido (GB), Alemania (DE), Australia (AU) y Francia (FR).`,
              "La disponibilidad por producto y país se valida automáticamente con el inventario real durante el pago.",
            ],
          },
          {
            heading: "2. Precios, moneda y aranceles",
            paragraphs: [
              "Todos los precios y tarifas de envío se muestran en dólares estadounidenses (USD).",
              "Las opciones de envío se confirman antes de completar el pago. Los impuestos de importación, IVA o cargos aduaneros locales no se cobran por adelantado y corren por cuenta del destinatario cuando correspondan.",
            ],
          },
          {
            heading: "3. Procesamiento y seguimiento",
            paragraphs: [
              "Las solicitudes sin pagar no reservan inventario ni inician el envío. Tras confirmarse el pago con el proveedor, revisamos la dirección, reservamos inventario y registramos el número de seguimiento del transportista al despachar.",
            ],
          },
        ],
      },
    }[locale];
  }

  if (slug === "returns") {
    return {
      en: {
        title: "Returns & Refunds Policy",
        subtitle: `How cancellations, returns, inspections and verified refunds are handled at ${brandEnglish}.`,
        updated: "Refunds are returned to the original payment method",
        sections: [
          {
            heading: "1. Cancelling an Unpaid Order",
            paragraphs: [
              "Signed-in buyers may cancel an unpaid order directly from My Account as long as no active payment session is in progress and no shipment has been dispatched.",
              "Once payment has been captured, cancellations and returns are handled through an auditable after-sale request.",
            ],
          },
          {
            heading: "2. Submitting a Return or Refund Request",
            paragraphs: [
              "For paid, dispatched orders, you may request a return or refund within 30 days of delivery for unused items in original condition, or promptly upon receiving damaged, defective, or incorrect items.",
              "Signed-in customers can submit a return or refund request directly from My Account → My Orders by selecting the affected item quantities and providing a clear reason.",
            ],
          },
          {
            heading: "3. Review, Return Receipt & Refund Settlement",
            paragraphs: [
              "Every after-sale request is reviewed by store operations. Return cases require confirmation of return receipt before refund settlement; approved refund cases enter the refund queue.",
              "Approved refunds are issued back to the original payment channel (such as Waffo or Stripe) and recorded with a verifiable provider refund reference. Depending on your card issuer or bank, settled refunds typically appear on your statement within 5–10 business days.",
            ],
          },
          {
            heading: "4. Need Assistance?",
            paragraphs: [contactLine],
          },
        ],
      },
      zh: {
        title: "退换与退款政策",
        subtitle: `${brandName} 订单取消、退货审核、验货与原路退款的处理规范。`,
        updated: "已确认退款按原支付渠道退回",
        sections: [
          {
            heading: "1. 未付款订单取消",
            paragraphs: [
              "已登录会员可在「我的账户 → 我的订单」中直接取消未付款且无进行中支付会话的订单，不会产生任何扣款。",
              "若订单已完成在线支付，取消与退款需进入可审计的售后流程处理。",
            ],
          },
          {
            heading: "2. 退货与退款申请",
            paragraphs: [
              "已付款且已发货的订单，如商品完好未使用，可在签收后 30 天内申请退货；如遇到破损、缺件或错发，请尽快提交售后申请并说明具体情况。",
              "已登录买家可直接在「我的账户 → 我的订单」中选择对应商品数量并提交退货或退款申请。",
            ],
          },
          {
            heading: "3. 审核、回仓与退款到账",
            paragraphs: [
              "门店运营团队会逐笔审核售后单；退货类售后需在确认收到退回商品后进入待退款队列，仅退款类在审核通过后进入待退款队列。",
              "退款将通过原收款渠道（如 Waffo 或 Stripe）原路退回，并在系统中记录可核查的渠道退款单号。受发卡行或银行清算周期影响，退款通常在 5–10 个工作日内到账。",
            ],
          },
          {
            heading: "4. 售后服务联系",
            paragraphs: [contactLine],
          },
        ],
      },
      es: {
        title: "Política de Devoluciones y Reembolsos",
        subtitle: `Cancelaciones, solicitudes posventa y reembolsos verificados en ${brandEnglish}.`,
        updated: "Reembolsos al método de pago original",
        sections: [
          {
            heading: "1. Cancelación de pedidos sin pagar",
            paragraphs: [
              "Los clientes con sesión iniciada pueden cancelar un pedido sin pagar desde Mi cuenta siempre que no haya una sesión de pago activa ni un envío registrado.",
            ],
          },
          {
            heading: "2. Solicitudes de devolución o reembolso",
            paragraphs: [
              "Para pedidos pagados y enviados, puedes solicitar una devolución o reembolso dentro de los 30 días posteriores a la entrega desde Mi cuenta → Mis pedidos, indicando las cantidades afectadas y el motivo.",
            ],
          },
          {
            heading: "3. Verificación y liquidación del reembolso",
            paragraphs: [
              "Cada caso es revisado por el equipo de operaciones. Los reembolsos aprobados se procesan a través del proveedor de pagos original (como Waffo o Stripe) con referencia auditable y suelen reflejarse en 5–10 días hábiles según tu banco.",
            ],
          },
          {
            heading: "4. Soporte",
            paragraphs: [contactLine],
          },
        ],
      },
    }[locale];
  }

  if (slug === "privacy") {
    return {
      en: {
        title: "Privacy Policy",
        subtitle: `What data ${brandEnglish} collects, how it is used to fulfill orders, and how your payment information is protected.`,
        updated: "Payment cards are handled exclusively by hosted gateways",
        sections: [
          {
            heading: "1. Information We Collect",
            paragraphs: [
              "When you create an account, save a default shipping address, or place an order, we collect only the details needed to authenticate your account and fulfill deliveries: email address, display name, recipient name, shipping address, postal code, phone number, and order item records.",
              "Your shopping bag, saved items, language, and destination preferences are stored locally in your browser so the storefront functions without third-party ad tracking.",
            ],
          },
          {
            heading: "2. Payment Security",
            paragraphs: [
              `${brandEnglish} does NOT collect, process, or store raw credit card numbers, CVV codes, or bank credentials on our servers. All online payments take place on PCI-DSS compliant hosted checkout pages operated by our configured payment providers (such as Waffo or Stripe).`,
            ],
          },
          {
            heading: "3. How We Use & Share Data",
            paragraphs: [
              "We use your order and contact details strictly to confirm payments, dispatch shipments with logistics carriers, send transactional order emails (order saved, paid, shipped, refunded), and resolve after-sale requests.",
              "We do not sell personal information to third-party data brokers.",
            ],
          },
          {
            heading: "4. Cookies, Sessions & Data Rights",
            paragraphs: [
              "Signed-in customer sessions use HttpOnly, SameSite session cookies solely for account authentication and order history access. You can update your profile, change your password, edit your saved shipping address, or sign out of all sessions at any time from My Account.",
              contactLine,
            ],
          },
        ],
      },
      zh: {
        title: "隐私政策",
        subtitle: `${brandName} 如何收集、使用与保护您的账户、收货及订单信息。`,
        updated: "不保存银行卡明文，支付全程由托管网关完成",
        sections: [
          {
            heading: "1. 我们收集的信息",
            paragraphs: [
              "在您注册账户、保存默认收货地址或提交订单时，我们仅收集履行交易与配送所必需的信息：电子邮箱、昵称、收件人姓名、收货地址、邮编、联系电话及商品订单明细。",
              "购物袋、收藏夹、语言与配送目的地偏好默认保存在您本地浏览器中，不依赖第三方广告追踪。",
            ],
          },
          {
            heading: "2. 支付信息安全",
            paragraphs: [
              `${brandName} 服务器不采集、不处理也不存储您的信用卡卡号、安全码（CVV）或银行凭据。所有在线支付均跳转至合规支付服务商（如 Waffo 或 Stripe）的托管收银台完成。`,
            ],
          },
          {
            heading: "3. 信息使用与共享边界",
            paragraphs: [
              "您的信息仅用于支付对账、物流承运商发货、发送交易通知邮件（下单、已付款、已发货、已退款）以及处理售后申请。我们不会向第三方数据经纪商出售您的个人信息。",
            ],
          },
          {
            heading: "4. Cookie、会话与您的权利",
            paragraphs: [
              "登录态仅使用 HttpOnly、SameSite 安全 Cookie 维持身份验证。您随时可在「我的账户」中修改个人资料、更新默认收货地址、修改密码或一键退出全部设备。",
              contactLine,
            ],
          },
        ],
      },
      es: {
        title: "Política de Privacidad",
        subtitle: `Cómo ${brandEnglish} recopila, usa y protege los datos de tu cuenta y pedidos.`,
        updated: "Nunca almacenamos números de tarjeta",
        sections: [
          {
            heading: "1. Datos recopilados",
            paragraphs: [
              "Solo recopilamos los datos necesarios para gestionar tu cuenta y enviar tus pedidos: correo electrónico, nombre, dirección de entrega, código postal, teléfono e historial de artículos.",
            ],
          },
          {
            heading: "2. Seguridad de pagos",
            paragraphs: [
              `${brandEnglish} no almacena datos de tarjetas bancarias ni códigos CVV. Los pagos se procesan únicamente en pasarelas alojadas externas (como Waffo o Stripe).`,
            ],
          },
          {
            heading: "3. Uso de datos y tus derechos",
            paragraphs: [
              "Utilizamos tus datos solo para confirmar pagos, enviar paquetes, remitir correos transaccionales y gestionar devoluciones. Nunca vendemos tu información personal.",
              contactLine,
            ],
          },
        ],
      },
    }[locale];
  }

  if (slug === "terms") {
    return {
      en: {
        title: "Terms of Service",
        subtitle: `Conditions governing storefront browsing, customer accounts, orders and payments on ${brandEnglish}.`,
        updated: "Applies to all storefront visitors and registered buyers",
        sections: [
          {
            heading: "1. Storefront Catalog & Pricing",
            paragraphs: [
              `All products on ${brandEnglish} are priced in USD and subject to live inventory availability. While we strive to keep product descriptions, variant options, and prices accurate, we reserve the right to correct typographical errors or cancel orders affected by pricing or stock discrepancies before dispatch.`,
            ],
          },
          {
            heading: "2. Orders & Payment Verification",
            paragraphs: [
              "Submitting checkout details creates a shopping request. Inventory is reserved only when an online payment session opens and payment is finalized only upon server-side confirmation from the configured payment gateway.",
              "When online payment gateways are paused or undergoing maintenance, saved requests incur no charge.",
            ],
          },
          {
            heading: "3. Customer Accounts",
            paragraphs: [
              "You are responsible for maintaining the confidentiality of your account password and providing accurate recipient contact details. Automated abuse, fraudulent chargebacks, or attempts to bypass storefront security controls may result in account suspension.",
            ],
          },
          {
            heading: "4. Liability & Policy Updates",
            paragraphs: [
              "Delivery estimates depend on customs clearance and international carrier operations. We may update these policies as store capabilities evolve; the latest published version on this storefront applies to new orders.",
            ],
          },
        ],
      },
      zh: {
        title: "服务条款",
        subtitle: `使用 ${brandName} 商城浏览、注册会员、下单与支付时适用的基本规则。`,
        updated: "适用于所有访客与注册会员",
        sections: [
          {
            heading: "1. 商品展示与价格",
            paragraphs: [
              `${brandName} 商城商品均以美元（USD）标价，并以实时库存为准。如因系统同步或录入出现明显价格/库存偏差，我们保留在发货前与您沟通修正或取消订单并全额退款的权利。`,
            ],
          },
          {
            heading: "2. 下单与支付生效条件",
            paragraphs: [
              "提交收货信息仅保存为待付款购物需求；只有在开启在线支付会话并由支付服务商向服务端确认付款成功后，订单才会进入正式履约流程。",
              "若在线支付通道处于维护或未开启状态，保存购物需求不会产生扣款。",
            ],
          },
          {
            heading: "3. 账户安全与合规使用",
            paragraphs: [
              "请妥善保管您的账户密码并填写真实有效的收货与联系方式。禁止通过自动化恶意请求、欺诈拒付或绕过安全校验的方式使用本站点。",
            ],
          },
          {
            heading: "4. 物流免责与条款更新",
            paragraphs: [
              "跨境运输时效受目的地清关及承运商排期影响。随着商城业务扩展，我们可能更新本服务条款，更新后的条款适用于新提交的订单。",
            ],
          },
        ],
      },
      es: {
        title: "Términos de Servicio",
        subtitle: `Condiciones de uso de la tienda, cuentas de cliente, pedidos y pagos en ${brandEnglish}.`,
        updated: "Aplicable a visitantes y clientes registrados",
        sections: [
          {
            heading: "1. Catálogo y precios",
            paragraphs: [
              `Todos los productos de ${brandEnglish} se muestran en USD y dependen del inventario en tiempo real. Nos reservamos el derecho de corregir errores evidentes de precio o inventario antes del envío.`,
            ],
          },
          {
            heading: "2. Confirmación de pedidos y pagos",
            paragraphs: [
              "Guardar los datos de envío crea una solicitud sin cargo. El pedido entra en preparación únicamente cuando el proveedor de pagos confirma el cobro en el servidor.",
            ],
          },
          {
            heading: "3. Cuentas y actualizaciones",
            paragraphs: [
              "Eres responsable de mantener la confidencialidad de tu contraseña y de proporcionar datos de envío precisos. Podemos actualizar estos términos para reflejar mejoras del servicio.",
            ],
          },
        ],
      },
    }[locale];
  }

  return {
    en: {
      title: "Contact & Support",
      subtitle: `How to check order status, manage your account, or reach the ${brandEnglish} support team.`,
      updated: "Self-service tools available 24/7",
      sections: [
        {
          heading: "1. Order Tracking & Self-Service",
          paragraphs: [
            "For the fastest answer about payment status, carrier tracking numbers, or delivery progress, visit Track Order with your order number (MW-...) and checkout email, or sign in to My Account to view all linked orders.",
            "Signed-in buyers can cancel eligible unpaid orders or submit return/refund requests directly from their order history.",
          ],
        },
        {
          heading: "2. Direct Support Contact",
          paragraphs: [
            supportEmail
              ? `Email us at ${supportEmail} with your order number (MW-...) and a brief description of your question. We respond to order and after-sale inquiries on business days.`
              : "Direct email support address will be listed here once store mail is activated. In the meantime, use Track Order or My Account for order verification and after-sale submissions.",
          ],
        },
        {
          heading: "3. Store Information",
          paragraphs: [
            `Storefront brand: ${brandName}. Currency: USD. Supported destinations: United States, Canada, United Kingdom, Germany, Australia, and France.`,
          ],
        },
      ],
    },
    zh: {
      title: "联系我们与客户支持",
      subtitle: `查询订单进度、处理售后或联系 ${brandName} 客服团队的方式。`,
      updated: "自助查单与售后入口全天可用",
      sections: [
        {
          heading: "1. 订单查询与自助售后",
          paragraphs: [
            "如需查询付款状态、物流单号或包裹进度，可随时前往「查询购物需求」输入订单号（MW-...）与下单邮箱，或登录「我的账户」查看关联订单。",
            "已登录买家可在「我的账户 → 我的订单」中直接取消符合条件的未付款订单，或对已发货订单发起退货/退款申请。",
          ],
        },
        {
          heading: "2. 客服联系通道",
          paragraphs: [
            supportEmail
              ? `您可发送邮件至 ${supportEmail}，并在主题或正文中注明订单号（MW-...）与问题说明，我们会在工作日尽快回复。`
              : "门店客服邮箱将在配置发信服务后在此公布。当前您可通过「查询购物需求」或「我的账户」自助查询订单与提交售后申请。",
          ],
        },
        {
          heading: "3. 站点基础信息",
          paragraphs: [
            `商城品牌：${brandName}。结算币种：美元（USD）。支持配送国家：美国、加拿大、英国、德国、澳大利亚、法国。`,
          ],
        },
      ],
    },
    es: {
      title: "Contacto y Soporte",
      subtitle: `Cómo consultar pedidos, gestionar tu cuenta o contactar al equipo de ${brandEnglish}.`,
      updated: "Autoservicio disponible 24/7",
      sections: [
        {
          heading: "1. Seguimiento y autoservicio",
          paragraphs: [
            "Consulta el estado de pago o el número de seguimiento en la página de seguimiento con tu número de pedido (MW-...) y correo, o inicia sesión en Mi cuenta para cancelar pedidos sin pagar o iniciar devoluciones.",
          ],
        },
        {
          heading: "2. Contacto directo",
          paragraphs: [
            supportEmail
              ? `Escríbenos a ${supportEmail} indicando tu número de pedido (MW-...) y una breve descripción de tu consulta.`
              : "El correo de soporte directo se publicará aquí una vez activado el servicio de correo de la tienda.",
          ],
        },
      ],
    },
  }[locale];
}

export function PolicyPage({ slug, supportEmail }: { slug: PolicySlug; supportEmail: string | null }) {
  const [locale, setLocale] = useStoreLocale();
  const doc = buildPolicy(slug, locale, supportEmail);
  const backLabel = locale === "zh" ? "返回商城" : locale === "es" ? "Volver a la tienda" : "Back to storefront";
  const trackLabel = locale === "zh" ? "查询订单" : locale === "es" ? "Seguir pedido" : "Track order";
  const accountLabel = locale === "zh" ? "我的账户" : locale === "es" ? "Mi cuenta" : "My account";

  return (
    <main className="site-shell store-shell market-shell policy-shell">
      <header className="policy-header">
        <div className="policy-header-inner">
          <a className="brand store-brand" href="/" aria-label={brandName}>
            <span className="brand-mark" aria-hidden="true">M</span>
            <span>{brandEnglish}<span className="market-brand-cn">{brandChinese}</span></span>
          </a>
          <div className="policy-header-actions">
            <a className="policy-back-link" href="/"><ArrowLeft aria-hidden="true" /><span>{backLabel}</span></a>
            <label className="language-control store-language">
              <span className="sr-only">Language</span>
              <Globe2 aria-hidden="true" />
              <select aria-label="Language" value={locale} onChange={(e) => setLocale(e.target.value as StoreLocale)}>
                <option value="en">EN · USD</option>
                <option value="zh">中文 · USD</option>
                <option value="es">ES · USD</option>
              </select>
            </label>
          </div>
        </div>
      </header>

      <div className="policy-layout">
        <nav className="policy-nav" aria-label="Store policies">
          {navLinks[locale].map((item) => (
            <a key={item.slug} href={`/${item.slug}`} aria-current={item.slug === slug ? "page" : undefined}>
              {item.label}
            </a>
          ))}
          <hr />
          <a href="/track"><PackageCheck aria-hidden="true" /><span>{trackLabel}</span></a>
          <a href="/account"><ShieldCheck aria-hidden="true" /><span>{accountLabel}</span></a>
        </nav>

        <article className="policy-article">
          <header className="policy-article-head">
            <h1>{doc.title}</h1>
            <p className="policy-subtitle">{doc.subtitle}</p>
            <span className="policy-meta">{doc.updated}</span>
          </header>

          {doc.sections.map((section) => (
            <section className="policy-section" key={section.heading}>
              <h2>{section.heading}</h2>
              {section.paragraphs.map((paragraph, idx) => (
                <p key={idx}>{paragraph}</p>
              ))}
            </section>
          ))}

          {slug === "contact" && supportEmail && (
            <div className="policy-contact-box">
              <Mail aria-hidden="true" />
              <a href={`mailto:${supportEmail}`}>{supportEmail}</a>
            </div>
          )}
        </article>
      </div>
    </main>
  );
}
