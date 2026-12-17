# 新服务器的商城、支付与验证码邮件

商城地址为 [https://156.239.41.161:8443/](https://156.239.41.161:8443/)。本机已有其他服务使用 443。访问这个 IP 的 HTTP 首页会跳转到 8443。商城没有从旧站迁入客户、商品或订单。

## 打开私有后台

在自己的终端打开 SSH 隧道，保持该窗口连接。

```powershell
ssh -p 59448 -L 127.0.0.1:8081:127.0.0.1:8081 root@156.239.41.161
```

首次登录后在服务器终端执行 `miova-admin-password`，按提示两次输入一个独立的后台密码，长度至少 16 个字符。只保留认证所需的摘要。初始化密码由服务器随机生成后丢弃。重新执行该命令会更换密码。

电脑访问 [后台](http://127.0.0.1:8081/ops) 或 [支付设置](http://127.0.0.1:8081/ops?view=payments)，用户名为 `admin`。退出时关闭浏览器页面并断开隧道。公网不提供后台入口。

## Waffo 托管收银台

1. 在 [Waffo](https://waffo.com/en/checkout) 完成商户审核，确认支持实物商品、美元、网站地址及通知地址使用 IP 和 8443 端口。若商户审核要求域名，先绑定域名并同步修改对外地址和回调。
2. 通知地址为 `https://156.239.41.161:8443/api/v1/payments/waffo/webhook`。服务端使用 [Waffo Node SDK](https://www.npmjs.com/package/@waffo/waffo-node) 3.4.0 的一次性支付接口。仅正式环境接受商城订单。
3. 在服务器执行 `miova-connect waffo`。按提示输入商户 ID、API Key、商户私钥和 Waffo 平台公钥。使用单行 Base64 编码的 RSA DER 密钥（私钥 PKCS#8，公钥 SPKI）。命令设置 `WAFFO_ENVIRONMENT=PRODUCTION` 并重启商城。不要把凭据放进命令参数、聊天或仓库。
4. 在后台「支付设置」勾选「Waffo 正式收款」并保存。[可用状态](https://156.239.41.161:8443/api/v1/payments/waffo) 中 `available` 代表本机配置和开关就绪。商户审批、真实到账和网络回调仍需另行验收。
5. 上架有库存且支持目标配送地区的商品。经授权进行真实小额付款，核对 Waffo 交易、商城订单号、实收币种和金额，检查只预留一次库存。回跳或查件时用原订单号与下单邮箱查询。退款需通过支付商处理。

支付请求基于数据库订单，付款前会核对价格、运费、配送地区和库存。两个支付渠道共用数据库中的有效付款限制。Waffo 请求号以 w 开头，长度 32，失败重试复用。订单通知经过签名验证后还会查单，核对商户订单号、请求号、渠道订单号、USD 和金额。只有 PAY_SUCCESS 才记为已付，只有确认 ORDER_CLOSE 才释放预留。付款页关闭、超时、返回商城或通知验签失败均不会触发已付。关闭新收款开关后仍需保留服务凭据，以便核对已有交易。`miova-web` 进程每 2 分钟自动巡检超期未终态会话并向支付商查单核实；运营人员也可在后台订单详情中点击「向 Waffo / Stripe 核对支付状态」手动触发对账（若 `miova-admin` 未配置正式密钥，则自动经回环地址 `WEB_INTERNAL_URL` 默认 `http://127.0.0.1:3100` 委托 `miova-web` 查单）。

## Resend 免费验证码邮件

1. 注册 [Resend](https://resend.com/pricing)，选择免费套餐，按 [域名验证说明](https://resend.com/docs/dashboard/domains/introduction) 为自己控制的发信域名配置 DNS。商城可以继续使用 IP。仅 IP 或共享测试发件人无法向普通顾客发信。
2. 准备已验证域名下的纯邮箱地址和只允许发信的 API Key。在服务器执行 `miova-connect resend`，按提示输入两项内容。脚本会重启会员服务。
3. [会员配置](https://156.239.41.161:8443/api/account/config) 中 `data.email` 表示已配置。用本人邮箱从会员页面验证实际收件及验证码登录。接口拒绝或超限时，商城不会把发送失败的验证码当作有效验证码。免费额度按服务商现行方案计，当前每日 100 封、每月 3,000 封。本次范围为会员验证码，不含营销邮件或订单通知。

## 运维注意事项

- 服务器使用 `miova-web`、`miova-admin` 和 `miova-account` 服务。正式地址在商城和后台的 `STOREFRONT_URL` 以及会员服务的 `ACCOUNT_PUBLIC_ORIGIN`。对应的 systemd 模板已声明可选环境文件 `EnvironmentFile=-/run/miova/waffo.env`（`miova-web`）、`EnvironmentFile=-/run/miova/resend.env`（`miova-account`）与 `EnvironmentFile=-/etc/miova/admin.auth`（`miova-admin`）。MySQL 专用账号通过本机 Unix socket 验证系统用户身份。Redis 和应用进程仅监听回环地址。
- 为避免长期保存第三方密钥，`miova-connect` 通过内存文件系统将配置交给对应进程，启动后立即删除临时文件。**服务重启或机器重启后，需要重新运行对应命令。** 如果要长期无人值守，请先配置经授权的外部密钥管理服务（或 `systemd-creds` 加密凭据）。重新接入前先核对待付款订单。
- `miova-certificate.timer` 负责检查 IP 短期证书续期。保留 80 端口的 HTTP-01 验证路径。每日 `miova-backup.timer` 负责商城 SQLite 本机快照。会员库、头像和商品图片需要独立备份。
- 开发和重新构建时执行 `npm run install:ci`（或在仓库根目录与 `backend/api` 分别执行 `npm ci`）安装锁定依赖。Waffo SDK 安装在 `backend/api` 并在 Node 构建时打入产物。验证可使用 `npm run test:commerce`、`npm run test:account`、`npm run build:selfhost` 和 `npm run test:selfhost-build`。真实服务凭据不应传入测试进程。
