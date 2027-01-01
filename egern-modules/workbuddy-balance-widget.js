/*
 * WorkBuddy 余额（Egern 小组件，深紫卡片+圆环风格，仿订阅流量小组件）
 * 深紫渐变底 + 深灰紫圆角卡 + 半圆环百分比 + 合计同心环。
 * 实时监控 6 个账号剩余积分：国际 5 + 国内 1，逐账号剩余/已用/总量，
 * 并显示每账号今日签到情况（已签+分/连签天数，未签橙色，未知灰色）。
 * 数据源：VPS 内网接口 http://100.80.229.94:3431/balances（只绑 Tailscale 内网，
 * 读喜鹊网关 quotas.json，剩余=总量-已用）。手机须开小松鼠走内网才能刷到；
 * 刷不到时显示上次缓存并标注。重置时间以接口 resetsAt 为准。
 * 环境变量：API_URL 接口地址（默认内网）/ REFRESH_MIN 刷新分钟（默认 5，
 * iOS 调度为准）/ WARN 低余额阈值（默认 50，低于变橙、0 变红）
 * THEME 保留兼容（本风格固定深紫，不再区分浅/深）。
 */
'use strict';

const BG = { type: 'linear', colors: ['#17102E', '#241545'], stops: [0, 1],
  startPoint: { x: 0, y: 0 }, endPoint: { x: 1, y: 1 } };
const CARD = '#2A2348';
const MAIN = '#FFFFFF';
const SUB = '#A79FC0';
const GREEN = '#2ED573';
const ORANGE = '#FF9F1A';
const RED = '#FF4757';
const PALETTE = ['#C44DFF', '#1E90FF', '#2ED573', '#FF9F1A', '#FF6B9D', '#00D2D3'];

function t(text, size, weight, color, extra) {
  return Object.assign({
    type: 'text', text: String(text == null ? '' : text),
    font: { size: size || 12, weight: weight || 'regular' },
    textColor: color, maxLines: 1, minScale: 0.55,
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
function pctOf(a) {
  if (!a || a.remain == null || !a.limit) return 0;
  return Math.max(0, Math.min(100, a.remain / a.limit * 100));
}
function mmddhhmm(iso) {
  if (!iso) return '--';
  const d = new Date(iso);
  if (isNaN(d)) return '--';
  const bj = new Date(d.getTime() + 8 * 3600 * 1000);
  const p = (x) => String(x).padStart(2, '0');
  return p(bj.getUTCMonth() + 1) + '-' + p(bj.getUTCDate()) + ' ' + p(bj.getUTCHours()) + ':' + p(bj.getUTCMinutes());
}
function hhmm(iso) { return mmddhhmm(iso).slice(6); }

/* 半圆环：底弧 + 前景弧（按剩余百分比）+ 下方百分比字 */
function semiRing(pct, color, size) {
  const r = 24, cx = 30, cy = 30;
  const p = Math.max(0, Math.min(100, pct)) / 100;
  const ang = Math.PI * (1 - p);
  const x = (cx + r * Math.cos(ang)).toFixed(1);
  const y = (cy - r * Math.sin(ang)).toFixed(1);
  const fg = p <= 0 ? '' :
    `<path d='M ${cx - r} ${cy} A ${r} ${r} 0 0 1 ${x} ${y}' fill='none' stroke='${color}' stroke-width='8' stroke-linecap='round'/>`;
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 60 46'>` +
    `<path d='M ${cx - r} ${cy} A ${r} ${r} 0 0 1 ${cx + r} ${cy}' fill='none' stroke='#3D3560' stroke-width='8' stroke-linecap='round'/>` +
    fg +
    `<text x='30' y='44' font-size='11' font-weight='bold' fill='${color}' text-anchor='middle'>${Math.round(pct)}%</text></svg>`;
  return { type: 'image', src: 'data:image/svg+xml,' + svg, width: size || 54, height: Math.round((size || 54) * 46 / 60) };
}

/* 合计同心环：每账号一圈（最多 6 圈，外到内） */
function totalRings(accs, size) {
  const cx = 50, cy = 50;
  let circles = '';
  accs.slice(0, 6).forEach((a, i) => {
    const r = 44 - i * 7;
    const c = 2 * Math.PI * r;
    const dash = (pctOf(a) / 100 * c).toFixed(1);
    circles += `<circle cx='${cx}' cy='${cy}' r='${r}' fill='none' stroke='#3D3560' stroke-width='5'/>` +
      `<circle cx='${cx}' cy='${cy}' r='${r}' fill='none' stroke='${PALETTE[i % 6]}' stroke-width='5' stroke-linecap='round' stroke-dasharray='${dash} ${c.toFixed(1)}' transform='rotate(-90 ${cx} ${cy})'/>`;
  });
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'>${circles}</svg>`;
  return { type: 'image', src: 'data:image/svg+xml,' + svg, width: size || 72, height: size || 72 };
}

export default async function (ctx) {
  const env = ctx.env || {};
  const apiUrl = (env.API_URL || 'http://100.80.229.94:3431/balances').trim();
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

  const header = (right) => row([
    { type: 'image', src: 'sf-symbol:chart.pie.fill', width: 16, height: 16, color: '#C44DFF' },
    t('WorkBuddy 余额', 15, 'bold', MAIN),
    { type: 'spacer' },
    t('●', 9, 'bold', ORANGE),
    t(right, 11, 'medium', SUB),
  ], { gap: 5 });

  if (!data || !data.accounts) {
    return {
      type: 'widget', padding: 14, refreshAfter, backgroundGradient: BG,
      children: [col([
        header('未更新'),
        { type: 'spacer' },
        t('连不上内网接口', 14, 'bold', RED),
        t('开小松鼠走内网再刷', 12, 'medium', SUB),
        t(apiUrl, 9, 'regular', SUB),
      ], { gap: 5 })],
    };
  }

  const accs = data.accounts;
  const totalRemain = (data.intlRemain || 0) + (data.domesticRemain || 0);
  const totalLimit = accs.reduce((s, a) => s + (a.limit || 0), 0);
  const totalUsed = accs.reduce((s, a) => s + (a.used || 0), 0);
  const readAt = accs.map((a) => a.readAt).filter(Boolean).sort().pop();
  const resetAt = accs.map((a) => a.resetsAt).filter(Boolean).sort()[0];
  const statusOf = (a) => a.remain == null ? ['--', SUB]
    : a.remain <= 0 ? ['已用完', RED]
    : (a.remain < warn || pctOf(a) < 20) ? ['偏低', ORANGE]
    : ['充足', GREEN];
  const shortName = (a) => String(a.name || '').replace(/^主号\s*/, '主号 ');
  /* 签到情况：接口每账号 signin {signed, day, credit, streak, at}，缺失/未知不编造 */
  const signinOf = (a) => {
    const s = a && a.signin;
    if (!s || s.signed == null) return ['签到未知', SUB, '签?'];
    if (!s.signed) return ['✗ 今日未签', ORANGE, '未签'];
    let txt = '✓ 今日已签';
    if (s.credit != null) txt += ' +' + fmt(s.credit);
    if (s.streak != null) txt += ' · 连签' + s.streak + '天';
    return [txt, GREEN, '✓签'];
  };
  const signedCount = data.signinSigned != null ? data.signinSigned
    : accs.filter((a) => a.signin && a.signin.signed).length;
  const signinSummary = '签到 ' + signedCount + '/' + accs.length;

  if (family.startsWith('accessory')) {
    return {
      type: 'widget', padding: 4, refreshAfter,
      children: [t('WB 剩 ' + fmt(totalRemain) + '（国际' + fmt(data.intlRemain) + '/国内' + fmt(data.domesticRemain) + '）' + signinSummary, 12, 'semibold', MAIN)],
    };
  }

  if (family === 'systemSmall') {
    const lowest = accs.filter((a) => a.remain != null).sort((a, b) => a.remain - b.remain)[0];
    return {
      type: 'widget', padding: 12, refreshAfter, backgroundGradient: BG,
      children: [col([
        header('更新 ' + hhmm(readAt)),
        { type: 'spacer' },
        row([totalRings(accs, 62),
          col([t('合计剩余', 10, 'medium', SUB),
               row([t(fmt(totalRemain), 26, 'bold', totalRemain <= 0 ? RED : MAIN), t('分', 11, 'semibold', SUB)], { alignItems: 'end', gap: 2 })], { gap: 1 }),
        ], { gap: 8 }),
        lowest ? t('最低 ' + shortName(lowest) + ' ' + fmt(lowest.remain) + ' · ' + signinSummary + ' · 重置 ' + hhmm(resetAt), 10, 'medium', statusOf(lowest)[1])
               : t(signinSummary + ' · 重置 ' + hhmm(resetAt), 10, 'medium', SUB),
      ], { gap: 4 })],
    };
  }

  const isLarge = family === 'systemLarge' || family === 'systemExtraLarge';

  /* 账号卡（大号详细版，仿截图：圆点+名+状态 / 大数字+半圆环 / 已用/总量 / 状态绿字 / 重置） */
  const cardLarge = (a, i) => {
    const [st, stColor] = statusOf(a);
    const color = a.remain != null && a.remain <= 0 ? RED : PALETTE[i % 6];
    return col([
      row([t('●', 9, 'bold', PALETTE[i % 6]), t(shortName(a), 12, 'bold', MAIN),
           { type: 'spacer' }, t(st, 10, 'semibold', stColor)], { gap: 4 }),
      row([col([
             row([t(fmt(a.remain), 22, 'bold', a.remain != null && a.remain <= 0 ? RED : MAIN),
                  t('分', 11, 'semibold', SUB)], { alignItems: 'end', gap: 2 }),
             t('已用 ' + fmt(a.used) + ' / ' + fmt(a.limit), 10, 'medium', SUB),
           ], { gap: 1 }),
           { type: 'spacer' },
           semiRing(pctOf(a), color, 44)], { gap: 4 }),
      t((a.version || '') + ' · ' + (a.remain != null && a.remain <= 0 ? '已用完，等重置' : st) + ' · 重置 ' + hhmm(a.resetsAt), 9, 'semibold', stColor),
      t(signinOf(a)[0], 9, 'semibold', signinOf(a)[1]),
    ], { gap: 3, padding: [8, 10], borderRadius: 18, backgroundColor: CARD, flex: 1 });
  };

  /* 账号卡（中号紧凑版：3 列 × 2 行） */
  const cardSmall = (a, i) => {
    const [st, stColor] = statusOf(a);
    const color = a.remain != null && a.remain <= 0 ? RED : PALETTE[i % 6];
    return col([
      row([t('●', 8, 'bold', PALETTE[i % 6]), t(shortName(a), 10, 'bold', MAIN)], { gap: 3 }),
      row([t(fmt(a.remain), 19, 'bold', a.remain != null && a.remain <= 0 ? RED : MAIN),
           { type: 'spacer' }, semiRing(pctOf(a), color, 34)], { gap: 2 }),
      t('已用 ' + fmt(a.used) + '/' + fmt(a.limit) + ' · ' + st + ' · ' + signinOf(a)[2], 8, 'medium',
        a.signin && a.signin.signed === false ? ORANGE : stColor),
    ], { gap: 2, padding: [7, 8], borderRadius: 14, backgroundColor: CARD, flex: 1 });
  };

  const totalCard = col([
    row([t('Σ', 15, 'bold', '#C44DFF'), t(accs.length + ' 个账号合计', 13, 'bold', MAIN)], { gap: 5 }),
    row([totalRings(accs, isLarge ? 66 : 52),
      col([t('合计剩余', 10, 'medium', SUB),
           row([t(fmt(totalRemain), 24, 'bold', totalRemain <= 0 ? RED : MAIN), t('分', 11, 'semibold', SUB)], { alignItems: 'end', gap: 2 }),
           t('已用 ' + fmt(totalUsed) + ' / ' + fmt(totalLimit), 10, 'medium', SUB)], { gap: 1 }),
    ], { gap: 10 }),
    t('国际剩 ' + fmt(data.intlRemain) + ' · 国内剩 ' + fmt(data.domesticRemain) + ' · ' + signinSummary, 11, 'semibold', '#C44DFF'),
    t('重置 ' + mmddhhmm(resetAt) + (stale ? ' · 缓存数据' : ''), 9, 'regular', stale ? ORANGE : SUB),
  ], { gap: 4, padding: [9, 11], borderRadius: 18, backgroundColor: CARD, flex: 1 });

  let body;
  if (isLarge) {
    body = [];
    for (let i = 0; i < accs.length; i += 2) {
      body.push(row(accs.slice(i, i + 2).map((a, j) => cardLarge(a, i + j)), { gap: 10 }));
    }
    if (family === 'systemExtraLarge') body.push(totalCard);
  } else {
    body = [];
    for (let i = 0; i < accs.length; i += 3) {
      body.push(row(accs.slice(i, i + 3).map((a, j) => cardSmall(a, i + j)), { gap: 8 }));
    }
  }

  return {
    type: 'widget', padding: 12, refreshAfter, backgroundGradient: BG,
    children: [col([
      header((stale ? '缓存 ' : '更新 ') + mmddhhmm(readAt)),
      ...body,
      family === 'systemExtraLarge' ? t('', 1, 'regular', SUB)
              : t('Σ 合计剩 ' + fmt(totalRemain) + ' 分 · 国际 ' + fmt(data.intlRemain) + ' / 国内 ' + fmt(data.domesticRemain) +
                  ' · ' + signinSummary + ' · 重置 ' + hhmm(resetAt) + (stale ? ' · 缓存' : ''), 10, 'semibold', stale ? ORANGE : '#C44DFF'),
    ], { gap: isLarge ? 9 : 7 })],
  };
}
