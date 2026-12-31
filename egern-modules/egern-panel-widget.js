/*
 * 小松鼠面板（Egern 版，仿 Loon 面板 3.0 / 截图样式）
 *
 * 能读的（Egern JS API 实测口径）：
 *   - 各策略组延迟：ctx.http.get(探针, {policy: 策略组名}) 计时，超时显示「超时」
 *   - 出口 IP / 国家 / 城市：经主策略请求 ip-api，ctx.lookupIP 兜底组织名
 *   - 本机网络：ctx.device（Wi-Fi 名 / 蜂窝运营商 / 本机 IP / DNS）
 *   - 订阅剩余流量：填 SUB_URL 后读 subscription-userinfo 头（机场订阅）
 * 读不到的（Egern 无 MCP / 无对应 API，明说不编造）：
 *   - Egern 本次运行总流量、连接数、内存、当前选中节点名、运行时长
 *   - 远程切模式 / 切节点（小组件只能显示，点开进 Egern 手动切）
 * 替代：延迟历史柱状图（本地 storage 存最近 28 次主延迟）、各组延迟、出口信息。
 *
 * 环境变量（模块设置页填）：
 *   MAIN_POLICY  主策略组名，留空 = 按当前分流测（推荐先留空看通不通）
 *   GROUPS       右侧策略组，逗号分隔，可写 显示名=策略名；留空按尺寸默认：
 *                中号 AI,YouTube,Telegram,谷歌；大号 AI,Telegram,Spotify,TikTok,YouTube,Twitter,谷歌,自用家宽
 *   SUB_URL      订阅链接（选填，读剩余流量；不填显示出口信息）
 *   THEME        auto（默认跟随系统）/ light / dark
 *   REFRESH_MIN  刷新间隔分钟，默认 15（iOS 调度为准）
 */

'use strict';

const PROBES = [{ url: 'http://cp.cloudflare.com/generate_204', timeout: 3000 }, { url: 'https://cp.cloudflare.com/generate_204', timeout: 4000 }];
const DEFAULT_GROUPS = 'AI,YouTube,Telegram,谷歌';
const DEFAULT_GROUPS_LARGE = 'AI,Telegram,Spotify,TikTok,YouTube,Twitter,谷歌,自用家宽';
const PURPLE = { type: 'linear', colors: ['#7C3AED', '#5B21B6'], startPoint: { x: 0, y: 0 }, endPoint: { x: 1, y: 1 } };
const RED = { type: 'linear', colors: ['#DC2626', '#991B1B'], startPoint: { x: 0, y: 0 }, endPoint: { x: 1, y: 1 } };
const AMBER = { type: 'linear', colors: ['#D97706', '#92400E'], startPoint: { x: 0, y: 0 }, endPoint: { x: 1, y: 1 } };

function t(text, size, weight, color, extra) {
  return Object.assign({
    type: 'text', text: String(text == null ? '' : text),
    font: { size: size || 12, weight: weight || 'regular' },
    textColor: color || '#FFFFFF', maxLines: 1, minScale: 0.65,
  }, extra || {});
}
function row(children, extra) {
  return Object.assign({ type: 'stack', direction: 'row', alignItems: 'center', gap: 4, children }, extra || {});
}
function col(children, extra) {
  return Object.assign({ type: 'stack', direction: 'column', alignItems: 'start', gap: 3, children }, extra || {});
}
function flag(cc) {
  if (!cc || cc.length !== 2) return '🌐';
  return String.fromCodePoint(...[...cc.toUpperCase()].map((c) => 0x1f1e6 + c.charCodeAt(0) - 65));
}
function fmtBytes(n) {
  if (!isFinite(n) || n == null) return '--';
  const u = ['B', 'KB', 'MB', 'GB', 'TB']; let i = 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return (n >= 100 ? Math.round(n) : n.toFixed(n >= 10 ? 1 : 2)) + ' ' + u[i];
}

async function probeOnce(ctx, policy, probeDef) {
  const t0 = Date.now();
  try {
    const opt = { timeout: probeDef.timeout, credentials: 'omit' };
    if (policy) opt.policy = policy;
    const r = await ctx.http.get(probeDef.url + '?_t=' + t0, opt);
    // 任何 HTTP 响应都算通（404 等也证明经该策略组已连到服务器），只计延迟不看状态码
    if (r && typeof r.status === 'number' && r.status > 0) return { ms: Date.now() - t0, err: null };
    return { ms: null, err: 'HTTP ' + (r && r.status) };
  } catch (e) { return { ms: null, err: String((e && e.message) || e || 'error').slice(0, 40) }; }
}
// 明文探针先行（无 TLS 握手、快），失败换 https 兜底
async function probe(ctx, policy) {
  let last = { ms: null, err: '超时' };
  for (const pd of PROBES) {
    last = await probeOnce(ctx, policy, pd);
    if (last.ms != null) return last;
  }
  return last;
}
const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
// 全顺序探测：各组多半挤同一节点，并发会互相拖超时（实机 AI/谷歌出数、其余 5 组全超时）
// 失败组最后顺序重试一次，避免一时碰撞误报
async function probeGroups(ctx, defs) {
  const out = new Array(defs.length).fill(null);
  for (let i = 0; i < defs.length; i++) {
    out[i] = await probe(ctx, defs[i].policy);
    if (i < defs.length - 1) await sleep(150);
  }
  for (let i = 0; i < defs.length; i++) {
    if (out[i].ms == null) { await sleep(150); out[i] = await probe(ctx, defs[i].policy); }
  }
  return out;
}

async function exitInfo(ctx, policy) {
  const cacheKey = 'panel_exit_' + (policy || 'default');
  try {
    const c = ctx.storage.getJSON(cacheKey);
    if (c && Date.now() - c.at < 30 * 60 * 1000) return c;
  } catch (e) {}
  try {
    const opt = { timeout: 4000 };
    if (policy) opt.policy = policy;
    const r = await ctx.http.get('http://ip-api.com/json/?fields=status,country,countryCode,city,query,isp', opt);
    const d = await r.json();
    if (d && d.status === 'success') {
      const out = { at: Date.now(), ip: d.query, cc: d.countryCode, country: d.country, city: d.city, isp: d.isp };
      try { ctx.storage.setJSON(cacheKey, out); } catch (e) {}
      return out;
    }
  } catch (e) {}
  return null;
}

async function subInfo(ctx, url) {
  if (!url) return null;
  try {
    const c = ctx.storage.getJSON('panel_sub');
    if (c && Date.now() - c.at < 60 * 60 * 1000 && c.url === url) return c;
  } catch (e) {}
  try {
    const r = await ctx.http.get(url, { timeout: 6000, headers: { 'User-Agent': 'clash.meta' } });
    const h = r.headers && r.headers.get ? r.headers.get('subscription-userinfo') : null;
    if (!h) return null;
    const m = {};
    h.split(';').forEach((p) => { const [k, v] = p.trim().split('='); if (k) m[k.trim()] = Number(v); });
    const used = (m.upload || 0) + (m.download || 0);
    const out = { at: Date.now(), url, used, total: m.total || 0, remain: (m.total || 0) - used, expire: m.expire || 0 };
    try { ctx.storage.setJSON('panel_sub', out); } catch (e) {}
    return out;
  } catch (e) { return null; }
}

function spark(hist, dark) {
  const vals = hist.slice(-28);
  while (vals.length < 28) vals.unshift(null);
  const max = Math.max(300, ...vals.filter((v) => v != null));
  const bars = vals.map((v, i) => {
    const h = v == null ? 3 : Math.max(3, Math.round(v / max * 16));
    const c = v == null ? (dark ? '#3F3F46' : '#D4D4D8') : v < 200 ? '#14B8A6' : v < 450 ? '#7C3AED' : '#DC2626';
    return `<rect x='${i * 6}' y='${18 - h}' width='4' height='${h}' rx='2' fill='${c}'/>`;
  }).join('');
  return `data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 168 18'>${bars}</svg>`;
}

function groupCell(g, dark) {
  const main = dark ? '#FFFFFF' : '#111827';
  const sub = dark ? '#A1A1AA' : '#6B7280';
  const lat = g.ms == null ? (g.err || '超时') : g.ms + ' ms';
  const latColor = g.ms == null ? '#DC2626' : g.ms < 200 ? '#0D9488' : g.ms < 450 ? main : '#D97706';
  return col([
    t(g.label, 10, 'medium', sub),
    t(lat, g.ms == null ? 10 : 13, 'bold', latColor),
  ], { gap: 1, flex: 1 });
}

export default async function (ctx) {
  const env = ctx.env || {};
  const mainPolicy = (env.MAIN_POLICY || '').trim();
  const theme = (env.THEME || 'auto').trim();
  const darkText = theme === 'dark' ? '#FFFFFF' : theme === 'light' ? '#111827' : { light: '#111827', dark: '#FFFFFF' };
  const subText = theme === 'dark' ? '#A1A1AA' : theme === 'light' ? '#6B7280' : { light: '#6B7280', dark: '#A1A1AA' };
  const panelBg = theme === 'dark' ? '#18181B' : theme === 'light' ? '#FFFFFF' : { light: '#FFFFFF', dark: '#18181B' };
  const refreshMin = Math.max(5, parseInt(env.REFRESH_MIN || '15', 10) || 15);
  const refreshAfter = new Date(Date.now() + refreshMin * 60 * 1000).toISOString();
  const family = ctx.widgetFamily || 'systemMedium';

  const isLarge = family === 'systemLarge' || family === 'systemExtraLarge';
  // 旧版默认值（含 Google）视为未设置，自动换新默认，免用户手改已存设置
  const envGroups = (env.GROUPS || '').trim();
  const groupsRaw = !envGroups || envGroups === 'AI,YouTube,Telegram,Google'
    ? (isLarge ? DEFAULT_GROUPS_LARGE : DEFAULT_GROUPS) : envGroups;
  const groupDefs = groupsRaw
    .split(',').map((s) => s.trim()).filter(Boolean).slice(0, 8)
    .map((s) => { const [a, b] = s.split('='); return { label: a.trim(), policy: (b || a).trim() }; });

  // 全顺序：主延迟/出口/订阅/各组互不并发，防同节点探针碰撞
  const mainRes = await probe(ctx, mainPolicy || null);
  const mainMs = mainRes.ms;
  const exit = await exitInfo(ctx, mainPolicy || null);
  const sub = await subInfo(ctx, (env.SUB_URL || '').trim());
  const groupRes = await probeGroups(ctx, groupDefs);
  const groups = groupDefs.map((g, i) => ({ ...g, ms: groupRes[i].ms, err: groupRes[i].err }));

  let hist = [];
  try { hist = ctx.storage.getJSON('panel_hist') || []; } catch (e) {}
  hist.push(mainMs); hist = hist.slice(-28);
  try { ctx.storage.setJSON('panel_hist', hist); } catch (e) {}

  const dev = ctx.device || {};
  const net = dev.wifi && dev.wifi.ssid ? 'Wi-Fi ' + dev.wifi.ssid
    : dev.cellular && dev.cellular.carrier ? dev.cellular.carrier + (dev.cellular.radio ? ' ' + dev.cellular.radio : '')
    : '网络未知';
  const exitLine = exit ? `${flag(exit.cc)} ${exit.city || exit.country || ''}`.trim() : '出口未知';
  const leftGrad = mainMs == null ? RED : mainMs >= 450 ? AMBER : PURPLE;
  const bigLat = mainMs == null
    ? t('超时', 34, 'bold', '#FFFFFF')
    : row([t(String(mainMs), 40, 'bold', '#FFFFFF'), t('ms', 13, 'semibold', '#EDE9FE')], { alignItems: 'end', gap: 2 });

  const leftHeader = row([
    { type: 'image', src: 'sf-symbol:leaf.fill', width: 16, height: 16, color: '#FFFFFF' },
    col([t('Egern', 13, 'bold', '#FFFFFF'), t('分流', 10, 'medium', '#EDE9FE')], { gap: 0 }),
  ], { gap: 6 });
  const leftFoot = [
    t(mainPolicy || '当前分流', 11, 'semibold', '#FFFFFF'),
    t(`${exitLine} · ${net}`, 10, 'medium', '#EDE9FE'),
  ];
  // 大号：延迟上下各一个 spacer 垂直居中（组名/出口仍贴底）；小/中号保持延迟贴底
  const left = col(isLarge
    ? [leftHeader, { type: 'spacer' }, bigLat, { type: 'spacer' }, ...leftFoot]
    : [leftHeader, { type: 'spacer' }, bigLat, ...leftFoot],
  { gap: 3, padding: 12, flex: 2, backgroundGradient: leftGrad });

  if (family === 'systemSmall') {
    return { type: 'widget', padding: 0, refreshAfter, children: [left] };
  }
  if (family.startsWith('accessory')) {
    return {
      type: 'widget', padding: 4, refreshAfter,
      children: [t(mainMs == null ? 'Egern 超时' : `Egern ${mainMs}ms · ${exitLine}`, 12, 'semibold', darkText)],
    };
  }

  const dark = theme === 'dark';
  const topLine = sub && sub.total
    ? row([t('↓ 剩余 ' + fmtBytes(sub.remain), 14, 'bold', darkText), { type: 'spacer' }, t('↑ 已用 ' + fmtBytes(sub.used), 14, 'bold', darkText)])
    : row([t(exit ? '出口 ' + exit.ip : '出口未知', 13, 'bold', darkText), { type: 'spacer' }, t(net, 11, 'medium', subText)]);

  const showGroups = isLarge ? groups : groups.slice(0, 4);
  const gridRows = [];
  for (let i = 0; i < showGroups.length; i += 2) {
    gridRows.push(row(showGroups.slice(i, i + 2).map((g) => groupCell(g, dark)), { gap: 10 }));
  }
  const allFail = groups.length && groups.every((g) => g.ms == null);

  const right = col([
    topLine,
    { type: 'image', src: spark(hist, dark), width: 168, height: 18 },
    ...gridRows,
    ...(allFail ? [t('各组全超时：检查模块设置 GROUPS 组名是否与策略组一致', 10, 'medium', '#DC2626', { maxLines: 2 })] : []),
    ...(isLarge
      ? [t(`DNS ${(dev.dnsServers || []).join(' ') || '--'} · 本机 ${(dev.ipv4 && dev.ipv4.address) || '--'}`, 10, 'medium', subText),
         t('流量/连接/内存 Egern 无 API，读不到', 10, 'medium', subText)]
      : []),
  ], { gap: 6, padding: 12, flex: 3, backgroundColor: panelBg });

  return {
    type: 'widget', padding: 0, refreshAfter,
    children: [row([left, right], { gap: 0, alignItems: 'start', flex: 1 })],
  };
}
