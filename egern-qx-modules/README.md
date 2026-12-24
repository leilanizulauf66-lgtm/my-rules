# 小松鼠 Egern 模块库
ZenmoFeiShi QX 规则（经 jiuyueqingcheng Surge 版）自动转换为 Egern YAML 模块，每日跟随上游更新。
- 网页管理/挑选：GitHub Pages 首页（分类、搜索、收藏清单、更新状态、失效标记、一键复制导入链接）
- 导入：Egern「工具 → 模块」粘贴 `modules/<名称>.yaml` 的 raw 链接，需开启 MITM 并信任证书
- 转换：`convert.py`；自动同步：`.github/workflows/sync.yml` 每日 03:30（北京时间）
