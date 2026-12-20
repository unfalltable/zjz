# 新服务器的商城、支付与验证码邮件

当前线上商城地址为 [https://pnfall.com/](https://pnfall.com/)（部署目录 `/opt/miova/current`，数据目录 `/opt/miova/data`）。商城没有从旧站迁入客户、商品或订单。

## 打开私有后台

在自己的终端打开 SSH 隧道，保持该窗口连接（SSH 端口按实际服务器配置，如 `33532`）。

```powershell
ssh -p 33532 -L 127.0.0.1:8081:127.0.0.1:8081 root@156.239.41.161
```

首次登录后在服务器终端执行 `/opt/miova/bin/miova-admin-password`，按提示两次输入一个独立的后台密码，长度至少 16 个字符。只保留认证所需的摘要。初始化密码由服务器随机生成后丢弃。重新执行该命令会更换密码。

电脑访问 [后台](http://127.0.0.1:8081/ops) 或 [支付设置](http://127.0.0.1:8081/ops?view=payments)，用户名为 `admin`。退出时关闭浏览器页面并断开隧道。公网不提供后台入口。

## Waffo 托管收银台

1. 在 [Waffo](https://waffo.com/en/checkout) 完成商户审核，确认支持实物商品、美元及正式域名 `https://pnfall.com`。
2. 通知地址为 `https://pnfall.com/api/v1/payments/waffo/webhook`。服务端使用 [Waffo Node SDK](https://www.npmjs.com/package/@waffo/waffo-node) 3.4.0 的一次性支付接口。仅正式环境接受商城订单。
3. 在服务器执行 `/opt/miova/bin/miova-connect waffo`。按提示输入商户 ID、API Key、商户私钥和 Waffo 平台公钥。使用单行 Base64 编码的 RSA DER 密钥（私钥 PKCS#8，公钥 SPKI）。命令设置 `WAFFO_ENVIRONMENT=PRODUCTION` 并重启商城。不要把凭据放进命令参数、聊天或仓库。
4. 在后台「支付设置」勾选「Waffo 正式收款」并保存。[可用状态](https://pnfall.com/api/v1/payments/waffo) 中 `available` 代表本机配置和开关就绪。商户审批、真实到账和网络回调仍需另行验收。
5. 上架有库存且支持目标配送地区的商品。经授权进行真实小额付款，核对 Waffo 交易、商城订单号、实收币种和金额，检查只预留一次库存。回跳或查件时用原订单号与下单邮箱查询，登录会员也可在 `/account`「我的订单」直接查看。退款需通过支付商处理。

支付请求基于数据库订单，付款前会核对价格、运费、配送地区和库存。两个支付渠道共用数据库中的有效付款限制。Waffo 请求号以 w 开头，长度 32，失败重试复用。订单通知经过签名验证后还会查单，核对商户订单号、请求号、渠道订单号、USD 和金额。只有 PAY_SUCCESS 才记为已付，只有确认 ORDER_CLOSE 才释放预留。付款页关闭、超时、返回商城或通知验签失败均不会触发已付。关闭新收款开关后仍需保留服务凭据，以便核对已有交易。`miova-web` 进程每 2 分钟自动巡检超期未终态会话并向支付商查单核实；运营人员也可在后台订单详情中点击「向 Waffo / Stripe 核对支付状态」手动触发对账（若 `miova-admin` 未配置正式密钥，则自动经回环地址 `WEB_INTERNAL_URL` 默认 `http://127.0.0.1:3100` 委托 `miova-web` 查单）。

## Resend 邮件、直接注册与真实 IP 限流

1. 注册 [Resend](https://resend.com/pricing)，选择免费套餐，按 [域名验证说明](https://resend.com/docs/dashboard/domains/introduction) 为 `pnfall.com` 配置 DNS（SPF/DKIM）。共享测试发件人 `@resend.dev` 会被拒绝，无法向普通顾客发信。
2. 准备已验证域名下的纯邮箱地址（如 `noreply@pnfall.com`）和只允许发信的 API Key。在服务器执行 `/opt/miova/bin/miova-connect resend`（或在 root-only `0600` 的 `/etc/miova/{account,web,admin}.env` 中配置 `ACCOUNT_EMAIL_PROVIDER=resend`、`ACCOUNT_EMAIL_FROM`、`RESEND_API_KEY` 以持久启用验证码 + 下单/付款/发货通知邮件）。
3. [会员配置](https://pnfall.com/api/account/config) 中 `data.email` 表示已配置。在邮件服务尚未配置前，可在 `/etc/miova/account.env` 设置 `ACCOUNT_DIRECT_REGISTER=true` 开放「邮箱 + 密码 + 图形验证码」直接注册；一旦配置了 Resend（`data.email=true`），直接注册会自动关闭并切换为邮箱验证码注册。
4. 生产环境在 Nginx 覆写 `X-Real-IP $remote_addr` 的前提下，需在 `/etc/miova/web.env` 配置 `ACCOUNT_TRUST_NGINX_IP=true`、在 `/etc/miova/account.env` 配置 `ACCOUNT_TRUST_PROXY=loopback`，确保验证码与限流按真实客户端 IP 独立计数而非全站共享 `127.0.0.1`。

## 运维注意事项

- 服务器使用 `miova-web`、`miova-admin`、`miova-account`、`miova-mysql` 和 `miova-account-redis` 服务，部署根目录为 `/opt/miova/`。正式地址在商城和后台的 `STOREFRONT_URL` 以及会员服务的 `ACCOUNT_PUBLIC_ORIGIN`。对应的 systemd 模板已声明可选环境文件 `EnvironmentFile=-/run/miova/waffo.env`、`EnvironmentFile=-/run/miova/resend.env` 与 `EnvironmentFile=-/etc/miova/admin.auth`。MySQL 专用账号通过本机 Unix socket 验证系统用户身份，Redis 和应用进程仅监听回环地址。
- 为避免长期保存第三方密钥，`miova-connect` 通过内存文件系统将配置交给对应进程，启动后立即删除临时文件。**服务重启或机器重启后，需要重新运行对应命令。** 如果要长期无人值守，请改用受控 `0600` 环境文件或 `systemd-creds` 加密凭据。重新接入前先核对待付款订单。
- 每日 `miova-backup.timer` 负责商城 SQLite 本机快照（`/opt/miova/data/backups/`）。会员 MySQL 库、头像和商品图片需要独立备份。
- 开发和重新构建时执行 `npm run install:ci`（或在仓库根目录与 `backend/api` 分别执行 `npm ci`）安装锁定依赖。Waffo SDK 安装在 `backend/api` 并在 Node 构建时打入产物。验证可使用 `npm run test:commerce`、`npm run test:account`、`npm run build:selfhost` 和 `npm run test:selfhost-build`。真实服务凭据不应传入测试进程。
