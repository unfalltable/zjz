# 支付渠道与 PayPal 沙盒

商城当前以美元结账。正式选型按商户注册地、消费者卡片地区、结算币种以及换汇和提现成本比较。

## 美国主体方案

如果商户审核通过，优先用 Stripe 托管 Checkout 提供银行卡和 Apple Pay，PayPal 钱包作为补充。Stripe 自有托管结账页无需为商城额外注册 Apple Pay 支付域名。把 Apple Pay 嵌入商城页面时，需要注册显示该按钮的域名。[Stripe Apple Pay 文档](https://docs.stripe.com/apple-pay?platform=web)

下表为 2026-11-26 核对的公开标准费率。示例为美国本地支付、订单金额 50 美元、美元结算，费用四舍五入到美分。

| 渠道 | 美国本地交易 | 50 美元订单 | 国际交易 |
| --- | --- | ---: | --- |
| Stripe 在线银行卡 / Apple Pay | 2.90% + US$0.30 | US$1.75 | 国际卡加 1.50 个百分点，需换汇再加 1.00 个百分点。[Stripe 美国费率](https://stripe.com/pricing) |
| PayPal 钱包 | 3.49% + US$0.49 | US$2.24 | 国际商业交易加 1.50 个百分点。[PayPal 美国商家费率](https://www.paypal.com/us/business/paypal-business-fees) |
| PayPal Expanded Checkout 高级卡收单 | 2.89% + US$0.29 | 约 US$1.74 | 按适用的国际卡条款计费。该产品支持为符合资格的商户申请开通 Apple Pay。[PayPal 美国结账产品](https://www.paypal.com/us/business/accept-payments/checkout?locale.x=en_US) |
| Airwallex 在线银行卡 | 2.80% + US$0.30 | US$1.70 | 国际卡 4.30% + US$0.30。其美国收单页面也列出 Apple Pay。[Airwallex 美国收单](https://www.airwallex.com/en-us/payments) |

Stripe 的美国 ACH Direct Debit 公开费率为 0.80%，单笔封顶 5 美元，可在需要时独立评估。对比报价时核算退款、拒付、跨境和换汇费用及适用的账户套餐。[Stripe 美国费率](https://stripe.com/pricing)

如果先用美国个人或独资经营者，Stripe 会要求账户代表为美国个人并核验 SSN 或 ITIN。PayPal 可在 Business 账户按 Individual / Sole Proprietor 类型申请，也会核验个人税号。如果最终用美国 LLC 或公司，按实际主体类型提交企业税号及负责人资料，结算账户需按渠道规则核验。非美国负责人适用的核验材料依渠道和主体类型为准。[Stripe 美国个人主体核验](https://support.stripe.com/questions/business-rep-owner-tax-id-requirements-for-us-companies-sole-proprietorship-accounts) · [Stripe 美国公司核验](https://support.stripe.com/questions/business-rep-owner-tax-id-requirements-for-us-companies) · [PayPal 美国商户核验](https://www.paypal.com/us/cshelp/article/information-required-to-verify-your-business-on-paypal-help1407)

## 中国大陆与香港方案

| 方案 | 适用条件与公开费率 |
| --- | --- |
| PayPal 钱包 | 大陆跨境账户收取国际商业付款的标准费率为 4.40% + 0.30 美元（美元入账）。香港商业交易 3.90% 加固定费用，国际交易再加 0.50 个百分点。[中国大陆费率](https://www.paypal.com/c2/business/paypal-business-fees) · [香港费率](https://www.paypal.com/hk/business/paypal-business-fees) |
| PayPal 高级卡收单 | 大陆公开国际卡交易费率为 4.10% + 0.30 美元（美元入账），服务需申请并获批。[中国大陆 PayPal 商家费率](https://www.paypal.com/c2/business/paypal-business-fees) |
| Apple Pay | Apple 不另收商户手续费，底层按收单商和卡片费率结算。PayPal 有 Apple Pay 集成，开通需核对商户资格并验证出示按钮的 HTTPS 域名。[Apple 商户说明](https://applepaypartners.apple.com/merchants/partner-with-us) · [PayPal Apple Pay](https://developer.paypal.com/v5/apple-pay/integrate/) |
| Airwallex 卡收单和 Apple Pay | 大陆按主体与业务审核报价。香港公开费率为本地卡 3.30% + HK$2.35、国际卡 3.60% + HK$2.35。美元结算成本及接受的卡组织以商户协议为准。[大陆定价](https://www.airwallex.com/cn/pricing) · [香港定价](https://www.airwallex.com/en-hk/pricing) |
| Stripe 香港 | 美元结算的卡付款 3.40% + 0.30 美元，国际卡另加 0.50 个百分点，需换汇时另计。Stripe 公布的支持地区包含香港，开户需使用符合资格的主体。[香港定价](https://stripe.com/en-hk/pricing) · [商户可用地区](https://stripe.com/global) |

## 后台配置与三渠道沙盒验收

打开私有后台 `/ops?view=payments`。选择计划开户主体、首选渠道，并登记每家收单商的申请进度。需要联调的渠道勾选「允许沙盒测试」后保存。

| 渠道 | 沙盒需要的信息 |
| --- | --- |
| Stripe | 沙盒服务端密钥 `STRIPE_SANDBOX_SECRET_KEY`。账户可以启用银行卡及托管 Checkout 的 Apple Pay。 |
| PayPal | 沙盒应用的 `PAYPAL_SANDBOX_CLIENT_ID`、`PAYPAL_SANDBOX_CLIENT_SECRET`，以及独立测试买家。 |
| Airwallex | 沙盒 `AIRWALLEX_SANDBOX_CLIENT_ID`、`AIRWALLEX_SANDBOX_API_KEY`、`AIRWALLEX_SANDBOX_ACCOUNT_ID`。为账户开通在线收单和所需 API 权限，在渠道端启用 Apple Pay。 |

把沙盒变量注入后台服务环境。在后台界面查看是否检测到配置。若需指定独立 HTTPS 测试站点源，可设置 `PAYMENT_SANDBOX_RETURN_ORIGIN`，默认使用 `STOREFRONT_URL`。证件、税号和结算账户资料直接提交给收单商。测试按钮创建固定 US$1.00 的隔离会话，打开提供商测试页，在原后台页核验。测试结果仅写入后台支付测试表。

[Stripe 测试文档](https://docs.stripe.com/testing) · [PayPal 沙盒账户](https://developer.paypal.com/tools/sandbox/accounts/) · [Airwallex 测试文档](https://www.airwallex.com/docs/payments/integration-options/web-checkout/checkout-session/quickstart)

## PayPal 命令行沙盒验收

脚本使用独立的 PayPal Sandbox API 和固定 1 美元、合成收货地址的测试订单。它与商城订单库无连接。测试配置仅传入当前进程，由操作者在受控环境注入 `PAYPAL_SANDBOX_CLIENT_ID`、`PAYPAL_SANDBOX_CLIENT_SECRET` 和受控的 HTTPS 测试站点源 `PAYPAL_SANDBOX_RETURN_ORIGIN`。脚本输出沙盒订单号、测试确认链接和状态。

1. 运行 `node --experimental-strip-types scripts/paypal-sandbox.mjs --help`。
2. 以唯一测试引用及 UUID 运行 `create`。打开返回的链接，由 PayPal 沙盒买家账号确认。
3. 用同一测试引用、返回的 PayPal 订单 ID 和另一个 UUID 调用 `authorize`。
4. 授权为 `CREATED` 时，用同一引用、订单 ID 和第三个 UUID 调用 `capture`。只有扣款状态为 `COMPLETED` 才表示沙盒扣款完成。
5. 响应超时时先用 `inspect` 查状态。操作重试保留原请求 ID。PayPal 的幂等窗口因接口而异，超过窗口时先在沙盒控制台对账。

[PayPal 授权后扣款](https://developer.paypal.com/checkout/delay-capture) · [PayPal 幂等请求](https://developer.paypal.com/api/rest/reference/idempotency/)

## Stripe 正式收款

1. 使用符合要求的实际经营主体在 Stripe 开通商户账户，按 Stripe 提示完成身份、业务和银行账户核验。
2. 部署数据库迁移和新的 Web、后台构建。将 Web 服务的 `STOREFRONT_URL` 设为正式 HTTPS 商城地址，在服务器的支付服务环境配置 `STRIPE_LIVE_SECRET_KEY`。使用受限密钥时需允许创建和读取 Checkout Session。
3. 在 Stripe 正式环境添加 Webhook `https://<商城域名>/api/v1/payments/stripe/webhook`，订阅 `checkout.session.completed`、`checkout.session.expired` 和 `checkout.session.async_payment_succeeded`。将该端点专用签名密钥配置到 Web 服务的 `STRIPE_LIVE_WEBHOOK_SECRET`，重启 Web 服务。
4. 在 Stripe 的支付方式设置中启用 Apple Pay。由 Stripe 托管页面按账户、设备和卡片条件展示 Apple Pay，符合资格的顾客也可用银行卡结账。
5. 打开私有后台 `/ops?view=payments`，启用「Stripe 正式收款」并保存。通过真实可售的美元商品验收顾客付款、Stripe 收款通知、订单状态与库存变化。

顾客在结账后打开 Stripe 托管页面支付。待付款会话占用库存，Stripe 确认全额收款后原订单转为已付款。会话过期后库存按 Stripe 核验结果释放。关闭后台正式收款开关会暂停新会话，已有会话仍由回调处理。PayPal 与 Airwallex 目前用于沙盒联调。

[Stripe Checkout 到账确认](https://docs.stripe.com/checkout/fulfillment) · [Stripe Webhook 配置](https://docs.stripe.com/events/manage-webhook-endpoints) · [Stripe Apple Pay](https://docs.stripe.com/apple-pay?platform=web)

## Waffo 正式收款与 Resend 邮件

新 IP 站点的商户配置、支付状态核对、后台入口、验证码邮件和重启注意事项见 [新服务器操作说明](waffo-resend-operations.md)。Waffo 和 Stripe 独立开关，共用同一订单的付款占用限制。
