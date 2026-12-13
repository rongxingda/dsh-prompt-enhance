# 0.3.6 — 远程与反向代理访问支持（宿主 `peer` 鉴权 + 旧宿主 `trustedHosts` 白名单）

解决 `#11`：经 `remote-web-ui`、反向代理或局域网在手机/远程浏览器打开 `dsh web` 时，点击增强按钮一律收到 `403 forbidden: loopback-only`。按宿主两代鉴权架构拆成两条互不削弱默认安全的路径。

## 为什么必须按宿主版本分两条路

实查两代 `dsh-host-webserver` 源码，安全边界有本质区别：

| 宿主版本 | 宿主路由级鉴权 | 插件原有行为的问题 | 0.3.6 做法 |
|---|---|---|---|
| **`dsh >= 0.2.3`** | 默认对所有注册路由启用 `auth: 'required'`，先经 `webserver/authorize` 校验 `--trusted-host` / `Host` / `Origin` / `Sec-Fetch-Site` + 会话 token/cookie，通过后传第 3 参数 `peer` | 宿主已鉴权放行，但插件无视 `peer` 又做了一次 `isTrustedRequest(req)`，把合法远程请求拦死 | 识别有效 `peer` 对象直接放行，**零插件配置**开箱即用 |
| **`dsh <= 0.2.2`** | `webServer.register()` 无统一鉴权，只传 `(req, res)` 两个参数（`peer` 为 `undefined`） | 插件的 `src/loopback.ts` 是唯一准入围栏，一刀切拒绝 `X-Forwarded-For` 与非回环 `Host` | 维持默认回环不变，新增显式 opt-in `trustedHosts: string[]`（默认 `[]`） |

## 改了什么

1. **宿主 `peer` 放行（`src/enhance-routes.ts`）**：路由 `handler` 接收第 3 参数 `peer`；仅当 `peer` 是非 `null` 对象时视为宿主已鉴权，跳过 loopback 二次拦截。`enabled` 开关、路径、方法、`Content-Type`、请求体大小上限、并发与限流守卫全部保持不变。
2. **显式白名单 `trustedHosts`（`src/config.ts`、`src/loopback.ts`）**：
   - 第 18 个配置项，默认 `[]`，带 `.volatile()`，旧版已存配置节缺少该字段时自动降级为 `[]`。
   - `normalizeTrustedHost` 只接受非回环的裸 `host` 或 `host:port`（如 `dsh.example.com`、`dsh.example.com:8443`、`192.168.1.10:3080`、`[fd00::1]:8443`）；明确拒绝协议（`https://`）、路径、userinfo、通配符 `*`、尾冒号、前导零端口、未加括号 IPv6 以及回环字面量（防止本机 `X-Forwarded-For` 围栏被误削弱）。
   - 全路径拒绝 `Sec-Fetch-Site: cross-site`。走 `trustedHosts` 白名单路径时，`Host` 必须命中且合法，浏览器携带的 `Origin` 必须与 `Host` 在同协议下严格同 authority。
   - 配置节损坏时对未信任调用方 fail-closed 返回 `403`，不提前泄漏 `500` 配置诊断信息。
3. **文档同步**：更新 `README.md`、`README.zh-CN.md`（配置表与安全模型）及 `CONTRIBUTING.md`，写明旧宿主 `<= 0.2.2` 无独立插件路由 token，使用 `trustedHosts` 时必须在反向代理/中继层开启鉴权并透传原始 `Host` 头（如 Nginx `proxy_set_header Host $http_host;`）。

## 验证

新增 15 条测试（`tests/config.test.ts` 3 条、`tests/loopback.test.ts` 6 条、`tests/http-route.test.ts` 6 条）并更新 1 条字段枚举断言。对着旧源码 `a43a916` 反向验证：**11 条用例真实失败**（`config.test.ts` 4 条、`loopback.test.ts` 4 条、`http-route.test.ts` 3 条），其余 5 条为边界守卫回归，新旧均通过。

全量门禁：**24 文件 / 276 用例全绿**（原 261）；`lib/index.js` 重建完成，**18 / 18 字段均带 `volatile: true`**；typecheck 干净。
