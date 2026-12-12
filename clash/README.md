# Clash / mihomo 规则集

Clash Verge (mihomo 内核) 专用副本,由 ai/direct/proxy 三个规则集的 .list 版本转换而来(classical 格式,已去掉策略后缀)。
原规则集的 Shadowrocket / Egern / Karing 格式保持不变。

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
