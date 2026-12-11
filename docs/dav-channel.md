# dav 通道部署与运维（fnsite 版，2026-12-11 更新）

> 适用范围：飞牛 FN Connect 的 dav 子域名（`dav.cczhao12.fnos.net`）→ 纸上打飞机。
> 2026-12-11 起，反代层从自建 nginx 容器切换为 **fnsite**（fnOS 应用，Caddy 内核）。
> 本文件是运维交接的单一事实源；游戏本体代码零改动。

## 一、架构

```
玩家浏览器/手机
   │  https://dav.cczhao12.fnos.net（飞牛国内入口，真证书，飞牛管理）
   ▼
飞牛入口(TLS 终结) → FN Connect 隧道 → NAS trim-connect → 127.0.0.1:5006
   ▼
【DNAT 劫持】iptables nat OUTPUT：127.0.0.1 / ::1 的 5006 → 18000（davhook-apply.sh，未改动）
   ▼
fnsite 应用（18000，Caddy 内核，非 Docker）
   ▼
planeduel-server（127.0.0.1:28082，不变）
```

组件清单：

| 组件 | 说明 |
| --- | --- |
| fnsite 站点「炸飞机」 | host=`dav.cczhao12.fnos.net`，port=18000，upstream=`http://127.0.0.1:28082`，ws=auto，tls=pinned 自签证书 |
| fnsite 站点「localhost」 | host=`localhost`，上游同一游戏。**必须保留**，原因见第三节 |
| 自签证书 | SAN = `dav.cczhao12.fnos.net` + **`localhost`**。**必须保留 localhost SAN** |
| dav-gateway nginx 容器 | **已停用**，compose 目录保留作回滚（`docker compose up -d` 即回旧方案） |
| DNAT 劫持 | `davhook-apply.sh`，未改动；WebDAV 门面（fnOS WebDAV 服务保持开启）不变 |

## 二、游戏侧：本通道下客户端行为（已实测，勿改）

- 页面/静态资源、`/api/session`、`/api/wsmsg`（204）、`/api/poll`（含 25s hold 长轮询语义）全部正常；
- **dav 通道下 WebSocket 仍不可用**：飞牛入口剥掉 `Upgrade` 头是通道级限制，客户端照旧自动降级为长轮询（`localStorage.pd_transport=poll`），无需任何代码改动；
- **局域网 WS 直连现在走 fnsite:18000**（此前走 nginx:18000，行为一致）；
- 请求头：fnsite 与旧 nginx 等价设置 `X-Forwarded-For / X-Forwarded-Proto / X-Forwarded-Host / X-Real-IP`（set 覆盖模式），游戏代码无需适配。

## 三、已知事实：trim-connect 的 SNI/Host 是 `localhost`（写死，别再踩）

实测确认：trim-connect 连 5006 时走 **IPv6 loopback**，**TLS SNI 和 HTTP Host 头发来的都是 `localhost`**。
旧 nginx 不挑 SNI 所以从前无感；Caddy 严格匹配才暴露。因此 fnsite 侧必须：

1. 有一张 **SAN 含 `localhost`** 的证书（自签即可，本地段无人验真）；
2. 有一条 **host=`localhost`** 的站点（上游同一游戏），否则 Host=localhost 的请求命中兜底 403。

这是 fnOS 系统行为决定的必然，不是临时 hack。**证书 SAN 和 localhost 站点必须长期保留**；若 fnsite 后续放宽单级域名校验（已有问题报告提交维护方），可改为正规 UI 配置，但这两样不能去。

## 四、健康检查

```bash
# 本机（经劫持）
curl -skI https://127.0.0.1:5006/
#   期望 200，Server 头不再是 nginx；fnsite 不回 Server 头或回 Caddy 标识，以 `Via: 1.1 Caddy` 为准

# 外网
curl -skI https://dav.cczhao12.fnos.net/
#   期望 200 + Via: 1.1 Caddy

# 判读
#   401 + Basic realm  → DNAT 劫持失效（请求没到游戏）
#   403 + 兜底文案    → localhost 站点丢失（见第三节）
```

## 五、回滚

- **回 nginx 方案**：compose 目录还在，`docker compose up -d` 即回（旧 nginx.conf 的 gzip/Upgrade 头转发随之恢复）；
- **回 fnsite 方案**：停用/删除「炸飞机」和 localhost 两条站点；
- DNAT 劫持与 WebDAV 门面机制**均未变**，红线照旧（WebDAV 服务保持开启）。

## 六、易错点

- ~~nginx gzip_types 必须含 text/javascript、别开 http2~~ —— 随 nginx 下线作废；
- **别停用 localhost 站点 / 别去掉证书里的 localhost SAN** —— 见第三节；
- 证书：dav 域名的公网证书仍由飞牛自动管理（入口即终结，本地自签），描述为「SAN=dav 域名 + localhost」；
- 游戏本体无需发版；若发现 fnsite 链路下长轮询 hold 时长、WS 探测降级等行为差异，先取实测数据再改代码。
