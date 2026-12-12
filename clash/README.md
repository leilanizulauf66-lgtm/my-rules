# Clash / mihomo 规则集

Clash Verge (mihomo 内核) 专用副本,由 ai/direct/proxy 三个规则集的 .list 版本转换而来(classical 格式,已去掉策略后缀)。
原规则集的 Shadowrocket / Egern / Karing 格式保持不变。
2026-12-12 已补全 Clash 副本域名: clash-ai-proxy 558 条、clash-direct 261 条、clash-proxy 580 条(来源 MetaCubeX/meta-rules-dat geosite、blackmatrix7/ios_rule_script 及官方域名核对);原 ai/direct/proxy 规则集未改动。

## 加载方法 (Clash Verge)

订阅右键 -> 编辑 Merge(扩展配置),粘贴以下内容。`AI` / `PROXY` 换成订阅里实际的策略组名。

```yaml
rule-providers:
  my-ai:
    type: http
    behavior: classical
    format: text
    url: https://raw.githubusercontent.com/leilanizulauf66-lgtm/my-rules/main/clash/clash-ai-proxy.list
    path: ./ruleset/clash-ai-proxy.list
    interval: 86400
  my-direct:
    type: http
    behavior: classical
    format: text
    url: https://raw.githubusercontent.com/leilanizulauf66-lgtm/my-rules/main/clash/clash-direct.list
    path: ./ruleset/clash-direct.list
    interval: 86400
  my-proxy:
    type: http
    behavior: classical
    format: text
    url: https://raw.githubusercontent.com/leilanizulauf66-lgtm/my-rules/main/clash/clash-proxy.list
    path: ./ruleset/clash-proxy.list
    interval: 86400

prepend-rules:
  - RULE-SET,my-direct,DIRECT
  - RULE-SET,my-ai,AI
  - RULE-SET,my-proxy,PROXY
```

## 独立服务规则集 (2026-12-12 新增,来源 blackmatrix7/ios_rule_script)

- clash/clash-spotify.list (30 条)
- clash/clash-tiktok.list (35 条)
- clash/clash-youtube.list (183 条)
- clash/clash-google.list (701 条)
- clash/clash-telegram.list (46 条)

各自独立策略组: Spotify / TikTok / YouTube / Google / Telegram,规则顺序在代理集之前 (YouTube 在 Google 之前)。
