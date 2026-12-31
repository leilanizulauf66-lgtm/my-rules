/*
 * WorkBuddy 余额（Egern 小组件，液态玻璃风格）
 * 液态玻璃：紫青渐变底+半透明白玻璃卡片(borderRadius 16-22)+高光进度条
 * 实时监控 6 个账号剩余积分：国际 5 + 国内 1，逐账号显示剩余/总量+进度条。
 * 数据源：VPS 内网接口 http://100.80.229.94:3431/balances（只绑 Tailscale 内网，
 * 读喜鹊网关 quotas.json，剩余=总量-已用）。手机须开小松鼠走内网才能刷到；
 * 刷不到时显示上次缓存并标注。积分今晚 23:59:59 重置过期不结转（以接口 resetsAt 为准）。
 * 环境变量：API_URL 接口地址（默认内网）/ THEME auto|light|dark /
 *           REFRESH_MIN 刷新分钟（默认 5，iOS 调度为准）/ WARN 低余额变红阈值（默认 50）
 */
'use strict';

function t(text, size, weight, color, extra) {
  return Object.assign({
    type: 'text', text: String(text == null ? '' : text),
    font: { size: size || 12, weight: weight || 'regular' },
    textColor: color, maxLines: 1, minScale: 0.6,
  }, extra || {});
}
function row(children, extra) {
  return Object.assign({ type: 'stack', direction: 'row', alignItems: 'center', gap: 4, children }, extra || {});
}
function col(children, extra) {
  return Object.assign({ type: 'stack', direction: 'column', alignItems: 'start', gap: 3, children }, extra || {});
}
function fmt(n) {
  if (n == null || !isFinite(n)) return '--';
  return n >= 100 ? String(Math.round(n)) : (Math.round(n * 10) / 10).toString();
}
function bar(pct, color, dark) {
  const w = Math.max(0, Math.min(100, pct || 0)) * 1.4;
  const bg = dark ? '#3F3F46' : '#E5E7EB';
  return `data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 140 8'><rect width='140' height='8' rx='4' fill='${bg}'/><rect width='${w}' height='8' rx='4' fill='${color}' fill-opacity='0.85'/><rect x='1' y='1' width='${Math.max(0,w-2)}' height='3' rx='1.5' fill='#FFFFFF' fill-opacity='0.45'/></svg>`;
}
function hhmm(iso) {
  if (!iso) return '--';
  const d = new Date(iso);
  if (isNaN(d)) return '--';
  const bj = new Date(d.getTime() + 8 * 3600 * 1000);
  return String(bj.getUTCHours()).padStart(2, '0') + ':' + String(bj.getUTCMinutes()).padStart(2, '0');
}

const GLASS = { light: '#FFFFFFB8', dark: '#FFFFFF24' };
const GLASS_STRONG = { light: '#FFFFFFD9', dark: '#FFFFFF33' };
function liquidBg() {
  return { type: 'linear',
    colors: [{ light: '#E0E7FF', dark: '#1E1B4B' }, { light: '#CFFAFE', dark: '#164E63' }, { light: '#FCE7F3', dark: '#500724' }],
    stops: [0, 0.55, 1], startPoint: { x: 0, y: 0 }, endPoint: { x: 1, y: 1 } };
}
function glass(children, extra) {
  return Object.assign({ type: 'stack', direction: 'column', alignItems: 'start', gap: 3,
    padding: [7, 9], borderRadius: 16, backgroundColor: GLASS, children }, extra || {});
}

export default async function (ctx) {
  const env = ctx.env || {};
  const apiUrl = (env.API_URL || 'http://100.80.229.94:3431/balances').trim();
  const theme = (env.THEME || 'auto').trim();
  const dark = theme === 'dark';
  const main = theme === 'dark' ? '#FFFFFF' : theme === 'light' ? '#111827' : { light: '#111827', dark: '#FFFFFF' };
  const sub = theme === 'dark' ? '#A1A1AA' : theme === 'light' ? '#6B7280' : { light: '#6B7280', dark: '#A1A1AA' };
  const bg = theme === 'dark' ? '#18181B' : theme === 'light' ? '#FFFFFF' : { light: '#FFFFFF', dark: '#18181B' };
  const warn = parseFloat(env.WARN || '50') || 50;
  const refreshMin = Math.max(5, parseInt(env.REFRESH_MIN || '5', 10) || 5);
  const refreshAfter = new Date(Date.now() + refreshMin * 60 * 1000).toISOString();
  const family = ctx.widgetFamily || 'systemMedium';

  let data = null, stale = false;
  try {
    const r = await ctx.http.get(apiUrl + '?_t=' + Date.now(), { timeout: 6000 });
    data = await r.json();
    if (!data || !Array.isArray(data.accounts)) throw new Error('bad');
    try { ctx.storage.setJSON('wb_balances', data); } catch (e) {}
  } catch (e) {
    try { data = ctx.storage.getJSON('wb_balances'); } catch (e2) {}
    stale = true;
  }

  if (!data || !data.accounts) {
    return {
      type: 'widget', padding: 12, refreshAfter, backgroundGradient: liquidBg(),
      children: [col([
        t('WorkBuddy 余额', 14, 'bold', main),
        t('连不上内网接口', 12, 'semibold', '#DC2626'),
        t('开小松鼠走内网再刷', 11, 'medium', sub),
        t(apiUrl, 9, 'regular', sub),
      ], { gap: 4 })],
    };
  }

  const accs = data.accounts;
  const totalRemain = (data.intlRemain || 0) + (data.domesticRemain || 0);
  const readAt = accs.map((a) => a.readAt).filter(Boolean).sort().pop();
  const resetAt = accs.map((a) => a.resetsAt).filter(Boolean).sort()[0];
  const colorOf = (a) => a.remain == null ? '#9CA3AF' : a.remain <= 0 ? '#DC2626' : a.remain < warn ? '#D97706' : '#0D9488';

  const header = row([
    { type: 'image', src: 'sf-symbol:bolt.fill', width: 14, height: 14, color: '#7C3AED' },
    t('WorkBuddy 余额', 13, 'bold', main),
    { type: 'spacer' },
    t('剩 ' + fmt(totalRemain), 13, 'bold', totalRemain <= 0 ? '#DC2626' : '#0D9488'),
  ] , { gap: 5, padding: [6, 10], borderRadius: 99, backgroundColor: GLASS_STRONG });
  const foot = t(
    (stale ? '缓存 · ' : '') + '更新 ' + hhmm(readAt) + ' · 重置 ' + hhmm(resetAt) + ' · 国际剩 ' + fmt(data.intlRemain) + ' / 国内剩 ' + fmt(data.domesticRemain),
    9, 'medium', stale ? '#D97706' : sub);

  if (family.startsWith('accessory')) {
    return {
      type: 'widget', padding: 4, refreshAfter,
      children: [t('WB 剩 ' + fmt(totalRemain) + '（国际' + fmt(data.intlRemain) + '/国内' + fmt(data.domesticRemain) + '）', 12, 'semibold', main)],
    };
  }
  if (family === 'systemSmall') {
    const lowest = accs.filter((a) => a.remain != null).sort((a, b) => a.remain - b.remain)[0];
    return {
      type: 'widget', padding: 12, refreshAfter, backgroundGradient: liquidBg(),
      children: [col([
        header,
        { type: 'spacer' },
        glass([
          row([t(fmt(totalRemain), 34, 'bold', totalRemain <= 0 ? '#DC2626' : main), t('分', 12, 'semibold', sub)], { alignItems: 'end', gap: 2 }),
          t('国际 ' + fmt(data.intlRemain) + ' · 国内 ' + fmt(data.domesticRemain), 11, 'medium', sub),
          lowest ? t('最低 ' + lowest.name + ' ' + fmt(lowest.remain), 10, 'medium', colorOf(lowest)) : t('', 10, 'medium', sub),
        ], { borderRadius: 22, padding: [9, 12] }),
        foot,
      ], { gap: 3 })],
    };
  }

  const isLarge = family === 'systemLarge' || family === 'systemExtraLarge';
  const cell = (a) => glass([
    row([t(a.name, 11, 'semibold', main), { type: 'spacer' },
         t(fmt(a.remain) + '/' + fmt(a.limit), 11, 'bold', colorOf(a))], { gap: 4 }),
    { type: 'image', src: bar(a.limit ? a.remain / a.limit * 100 : 0, colorOf(a), dark), width: 140, height: 8 },
  ] , { gap: 3, flex: 1 });

  let body;
  if (isLarge) {
    body = accs.map(cell);
  } else {
    body = [];
    for (let i = 0; i < accs.length; i += 2) {
      body.push(row(accs.slice(i, i + 2).map(cell), { gap: 12 }));
    }
  }
  return {
    type: 'widget', padding: 12, refreshAfter, backgroundGradient: liquidBg(),
    children: [col([header, ...body, foot], { gap: isLarge ? 8 : 6 })],
  };
}
