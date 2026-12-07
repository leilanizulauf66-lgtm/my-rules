// Kotomi 面板每日签到（Egern 定时/手动脚本）
// 流程：读已抓取的会话（没有就提示用户先打开一次面板）→
// 定时任务先看共享随机时间，到点才签（手动“立即签到”不受影响，直接签）→
// 先 GET /api/v1/signin/me 查今天签过没有，签过了直接退出不重复签 →
// 没签就 POST /api/v1/signin 签到，成功记 done_date 防重复，失败一天只通知一次。
// 只做纯签到，绝不碰翻倍/赌的功能。
// 会话只有 7 天固定有效期（调接口不延长）。2026-12-07 起支持账号密码自动登录：
// 模块设置里填了 USERNAME/PASSWORD 后，没会话或会话过期（401）时先
// POST /api/v1/auth/login {username, password} 登录拿新会话（Set-Cookie: twilight_session）
// 再继续签到；没填账号密码时维持原来的抓取会话方式。

const PANEL = 'https://embymb.ichinosekotomi.com';
const TIME_URL = 'https://raw.githubusercontent.com/leilanizulauf66-lgtm/my-rules/main/egern-modules/checkin-time.json';
const UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';

// 上海日期（YYYY-MM-DD），不用 Intl，手动按 UTC+8 算。
function shanghaiToday() {
  const now = new Date(Date.now() + 8 * 3600 * 1000);
  const y = now.getUTCFullYear();
  const m = String(now.getUTCMonth() + 1).padStart(2, '0');
  const d = String(now.getUTCDate()).padStart(2, '0');
  return y + '-' + m + '-' + d;
}

// 上海现在几点几分（HH:MM）。
function shanghaiHM() {
  const now = new Date(Date.now() + 8 * 3600 * 1000);
  return String(now.getUTCHours()).padStart(2, '0') + ':' + String(now.getUTCMinutes()).padStart(2, '0');
}

// 解信封：{data: {...}} 或平铺 {...} 都认。
function unwrap(body) {
  if (!body || typeof body !== 'object') return null;
  if (body.data && typeof body.data === 'object') return body.data;
  return body;
}

// 发 HTTP 请求：优先用 Egern 原生客户端（$httpClient / $task.fetch，走 Egern 代理/MITM 网络栈）；
// 没有才用全局 fetch（Node 模拟测试用）。注意：Egern 里全局 fetch 是 JavaScriptCore 自带的，
// 不走 Egern 代理，对开 MITM 的站会直接报 Load failed，所以绝不能先用它。
async function httpRequest(method, url, headers, bodyText) {
  if (typeof $httpClient !== 'undefined' && $httpClient) {
    return await new Promise((resolve, reject) => {
      const fn = method === 'POST' ? $httpClient.post : $httpClient.get;
      fn({ url: url, headers: headers || {}, body: bodyText }, (err, resp, data) => {
        if (err) return reject(new Error(String(err)));
        let json = null;
        try { json = JSON.parse(data); } catch (e) { /* 非 JSON */ }
        resolve({ status: (resp && resp.status) || 0, text: data || '', json: json, headers: (resp && resp.headers) || null });
      });
    });
  }
  if (typeof $task !== 'undefined' && $task && typeof $task.fetch === 'function') {
    const res = await $task.fetch(url, {
      method: method,
      headers: headers || {},
      body: bodyText === undefined ? undefined : bodyText,
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch (e) { /* 非 JSON */ }
    return { status: res.status, text: text, json: json, headers: res.headers || null };
  }
  if (typeof fetch === 'function') {
    const ctrl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => { try { ctrl.abort(); } catch (e) { /* ignore */ } }, 15000) : null;
    try {
      const res = await fetch(url, {
        method: method,
        headers: headers || {},
        body: bodyText === undefined ? undefined : bodyText,
        signal: ctrl ? ctrl.signal : undefined,
      });
      const text = await res.text();
      let json = null;
      try { json = JSON.parse(text); } catch (e) { /* 非 JSON */ }
      return { status: res.status, text: text, json: json, headers: res.headers || null };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
  throw new Error('no http client');
}

// 从响应头里取全部 Set-Cookie 值（Egern 的 headers 可能是 Headers 对象、
// 也可能是普通对象，逐个方式都试）。
function setCookieValues(headers) {
  const out = [];
  if (!headers) return out;
  try {
    if (typeof headers.getAll === 'function') {
      const v = headers.getAll('set-cookie');
      if (Array.isArray(v)) v.forEach((x) => { if (x) out.push(String(x)); });
      if (out.length) return out;
    }
  } catch (e) { /* ignore */ }
  try {
    const v = headers['set-cookie'];
    if (Array.isArray(v)) v.forEach((x) => { if (x) out.push(String(x)); });
    else if (typeof v === 'string' && v) out.push(v);
    if (out.length) return out;
  } catch (e) { /* ignore */ }
  try {
    if (typeof headers.get === 'function') {
      const v = headers.get('set-cookie');
      if (v) out.push(String(v));
    }
  } catch (e) { /* ignore */ }
  return out;
}

// 从登录响应的 Set-Cookie 里提取 twilight_session，拼成 Cookie 头值。
function sessionFromHeaders(headers) {
  for (const sc of setCookieValues(headers)) {
    const mm = String(sc).match(/(?:^|;\s*)twilight_session=([^;]+)/i);
    if (mm) return 'twilight_session=' + mm[1].trim();
  }
  return '';
}

// 账号密码登录：POST /api/v1/auth/login {username, password}。
// 成功返回 'twilight_session=...'；失败抛 Error（带站点返回的错误信息）。
async function loginKotomi(user, pass) {
  const r = await httpRequest('POST', PANEL + '/api/v1/auth/login',
    { 'User-Agent': UA, 'Accept': 'application/json', 'Content-Type': 'application/json', 'Referer': PANEL + '/' },
    JSON.stringify({ username: user, password: pass }));
  const c = sessionFromHeaders(r.headers);
  if (r.status === 200 && c) return c;
  const d = unwrap(r.json);
  const msg = (d && (d.message || d.msg || d.error)) || (r.json && (r.json.message || r.json.error)) || '';
  throw new Error('HTTP ' + r.status + (msg ? '：' + String(msg).slice(0, 120) : (r.text ? '：' + String(r.text).slice(0, 120) : '')));
}

export default async function (ctx) {
  const notifyOn = String(ctx.env.NOTIFY || 'true').toLowerCase() !== 'false';
  const notify = (title, body) => {
    if (!notifyOn) return;
    try { ctx.notify({ title: title, body: body }); } catch (e) { /* ignore */ }
  };

  let stored = {};
  try {
    stored = ctx.storage.getJSON('kotomi_session') || {};
  } catch (e) {
    stored = {};
  }

  const today = shanghaiToday();
  const credUser = String(ctx.env.USERNAME || '').trim();
  const credPass = String(ctx.env.PASSWORD || '');
  const hasCreds = !!(credUser && credPass);
  let loginTried = false;
  // 账号密码登录拿新会话，成功后存下来并更新 cookie。失败抛错由调用方通知。
  const doLogin = async () => {
    loginTried = true;
    const c = await loginKotomi(credUser, credPass);
    cookie = c;
    stored.cookie = c;
    try { ctx.storage.setJSON('kotomi_session', stored); } catch (e) { /* ignore */ }
  };

  // 会话：优先用抓到的，抓不到就用模块设置里手动填的 Cookie。
  let cookie = String(stored.cookie || '').trim();
  if (!cookie && ctx.env.COOKIE) cookie = String(ctx.env.COOKIE).trim();
  // 只取其中的 twilight_session（手动填整行 Cookie 时也只认这一个）。
  const m = cookie.match(/(?:^|;\s*)twilight_session=([^;]+)/i);
  if (m) cookie = 'twilight_session=' + m[1].trim();
  if (!cookie) {
    if (hasCreds) {
      try {
        await doLogin();
      } catch (e) {
        failOnce(ctx, stored, today, notify, 'Kotomi 账号密码登录失败：' + e.message + '。请检查模块设置里的账号密码。');
        return;
      }
    } else {
      notify('Kotomi 签到', '还没抓到登录会话：请用 Egern 打开一次面板（embymb.ichinosekotomi.com，保持登录），会自动抓取会话，之后每天自动签到。也可以在模块设置里填账号密码自动登录。');
      return;
    }
  }

  // 今天已经签过（done_date 防重复），直接退出。
  if (stored.done_date === today) return;

  const isScheduled = !!ctx.cron;

  // 定时任务：看共享随机时间，到点才签；手动“立即签到”跳过这一步直接签。
  if (isScheduled) {
    let target = null;
    try {
      const t = await httpRequest('GET', TIME_URL, { 'User-Agent': UA });
      const tj = t.json;
      if (tj && tj.date === today && tj.when) target = new Date(tj.when);
    } catch (e) {
      target = null; // 取不到时间，走 11:30 兜底
    }
    if (target && !isNaN(target.getTime())) {
      if (Date.now() < target.getTime()) return; // 还没到点，等下一轮
    } else {
      // 取不到时间且 11:30 前就等，11:30 后直接签兜底。
      if (shanghaiHM() < '11:30') return;
    }
  }

  const headers = {
    'User-Agent': UA,
    'Cookie': cookie,
    'Accept': 'application/json',
    'Referer': PANEL + '/',
  };

  // 先查状态：今天签过没有。
  let me;
  try {
    me = await httpRequest('GET', PANEL + '/api/v1/signin/me', headers);
  } catch (e) {
    failOnce(ctx, stored, today, notify, '查签到状态失败：' + e.message);
    return;
  }
  if ((me.status === 401 || me.status === 403) && hasCreds && !loginTried) {
    // 会话过期：有账号密码就自动重新登录一次，再查一次状态。
    try {
      await doLogin();
      headers.Cookie = cookie;
      me = await httpRequest('GET', PANEL + '/api/v1/signin/me', headers);
    } catch (e) {
      failOnce(ctx, stored, today, notify, 'Kotomi 账号密码登录失败：' + e.message + '。请检查模块设置里的账号密码。');
      return;
    }
  }
  if (me.status === 401 || me.status === 403) {
    failOnce(ctx, stored, today, notify, hasCreds ? 'Kotomi 会话已过期且自动登录未成功：请检查模块设置里的账号密码，或用 Egern 打开一次面板重新抓取会话。' : 'Kotomi 会话已过期：请用 Egern 打开一次面板重新抓取会话，之后每天自动签到。也可以在模块设置里填账号密码自动登录。');
    return;
  }
  const meData = unwrap(me.json);
  if (!meData || typeof meData.today_signed === 'undefined') {
    // 没拿到预期字段，当解析失败处理，报原始形状，不报成功。
    failOnce(ctx, stored, today, notify, '查签到状态返回格式不对：' + String(me.text).slice(0, 200));
    return;
  }
  if (meData.today_signed) {
    stored.done_date = today;
    try { ctx.storage.setJSON('kotomi_session', stored); } catch (e) { /* ignore */ }
    return; // 今天已签过，不重复签
  }

  // 没签就签到。
  let sign;
  try {
    sign = await httpRequest('POST', PANEL + '/api/v1/signin', headers);
  } catch (e) {
    failOnce(ctx, stored, today, notify, '签到请求失败：' + e.message);
    return;
  }
  if ((sign.status === 401 || sign.status === 403) && hasCreds && !loginTried) {
    try {
      await doLogin();
      headers.Cookie = cookie;
      sign = await httpRequest('POST', PANEL + '/api/v1/signin', headers);
    } catch (e) {
      failOnce(ctx, stored, today, notify, 'Kotomi 账号密码登录失败：' + e.message + '。请检查模块设置里的账号密码。');
      return;
    }
  }
  if (sign.status === 401 || sign.status === 403) {
    failOnce(ctx, stored, today, notify, hasCreds ? 'Kotomi 会话已过期且自动登录未成功：请检查模块设置里的账号密码，或用 Egern 打开一次面板重新抓取会话。' : 'Kotomi 会话已过期：请用 Egern 打开一次面板重新抓取会话，之后每天自动签到。也可以在模块设置里填账号密码自动登录。');
    return;
  }
  const signData = unwrap(sign.json);
  const text = String((signData && (signData.message || signData.msg)) || sign.text || '');
  const ok = sign.status === 200 && (/签到成功/.test(text) || (signData && (signData.success === true || signData.today_signed === true || typeof signData.reward !== 'undefined')));
  if (!ok) {
    // 没拿到预期结果，当解析失败处理，报原始形状，不报成功。
    failOnce(ctx, stored, today, notify, '签到返回格式不对：' + String(sign.text).slice(0, 200));
    return;
  }

  stored.done_date = today;
  try { ctx.storage.setJSON('kotomi_session', stored); } catch (e) { /* ignore */ }
  const curName = (signData && signData.currency_name) || meData.currency_name || '积分';
  const gotRaw = signData ? (typeof signData.total_today !== 'undefined' ? signData.total_today : (signData.reward || signData.points || signData.amount)) : undefined;
  const got = (typeof gotRaw !== 'undefined' && gotRaw !== null && !isNaN(Number(gotRaw))) ? Number(gotRaw) : undefined;
  const bonus = signData ? signData.bonus_points : undefined;
  const streak = (signData && typeof signData.current_streak !== 'undefined') ? signData.current_streak : meData.current_streak;
  const cpRaw = meData.current_points;
  const cp = (typeof cpRaw !== 'undefined' && cpRaw !== null && !isNaN(Number(cpRaw))) ? Number(cpRaw) : undefined;
  let balText = '';
  if (typeof cp !== 'undefined' && typeof got !== 'undefined') balText = '，当前 ' + (cp + got) + ' ' + curName;
  else if (typeof cp !== 'undefined') balText = '，当前 ' + cp + ' ' + curName;
  notify('Kotomi 签到', '签到成功' + (typeof got !== 'undefined' ? '，+' + got + ' ' + curName : '') + (bonus ? '（含连签加成 +' + bonus + '）' : '') + (typeof streak !== 'undefined' && streak !== null ? '，连签 ' + streak + ' 天' : '') + balText + '。');
}

// 失败一天只通知一次（按日期记）。
function failOnce(ctx, stored, today, notify, body) {
  if (stored.fail_date === today) return;
  stored.fail_date = today;
  try { ctx.storage.setJSON('kotomi_session', stored); } catch (e) { /* ignore */ }
  notify('Kotomi 签到', body);
}
