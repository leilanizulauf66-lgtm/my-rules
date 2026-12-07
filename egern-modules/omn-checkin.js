// OmniAI 每日签到（Egern 定时/手动脚本）
// 流程：读已抓取的登录令牌（没有就提示用户先打开一次站点）→
// 定时任务先看共享随机时间，到点才签（手动“立即签到”不受影响，直接签）→
// 先 GET /api/checkin/status 查今天签过没有，签过了直接退出不重复签 →
// 没签就 POST /api/checkin 领取，再回查一次状态确认到账，成功记 done_date 防重复，失败一天只通知一次。
// 只做纯签到，不碰站内其它功能。签到奖励是站内调用额度（美元计）。
// 2026-12-07 起支持账号密码自动登录：模块设置里填了 USERNAME（邮箱）/PASSWORD 后，
// 没令牌或令牌过期时先用 refresh_token 换新（POST /api/v1/auth/refresh），
// 还不行就 POST /api/v1/auth/login {email, password} 重新登录拿一对新令牌
//（该站登录无 Turnstile，2026-12-07 已实测接口形状）；没填账号密码时维持抓取令牌方式。

const PANEL = 'https://sub.omniai.cc';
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

function money(v) {
  const n = Number(v);
  if (v === undefined || v === null || isNaN(n)) return '';
  return '$' + (Math.round(n * 100) / 100);
}

// 发 HTTP 请求：优先用 Egern 原生客户端（$httpClient / $task.fetch，走 Egern 代理/MITM 网络栈）；
// 没有才用全局 fetch（Node 模拟测试用）。Egern 里全局 fetch 不走 Egern 代理，对开 MITM 的站会直接失败，绝不能先用它。
async function httpRequest(method, url, headers, bodyText) {
  if (typeof $httpClient !== 'undefined' && $httpClient) {
    return await new Promise((resolve, reject) => {
      const fn = method === 'POST' ? $httpClient.post : $httpClient.get;
      fn({ url: url, headers: headers || {}, body: bodyText }, (err, resp, data) => {
        if (err) return reject(new Error(String(err)));
        let json = null;
        try { json = JSON.parse(data); } catch (e) { /* 非 JSON */ }
        resolve({ status: (resp && resp.status) || 0, text: data || '', json: json });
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
    return { status: res.status, text: text, json: json };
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
      return { status: res.status, text: text, json: json };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
  throw new Error('no http client');
}

// 账号密码登录：POST /api/v1/auth/login {email, password} -> data 里有 access_token / refresh_token。
// 成功返回解信封后的 data；失败抛 Error（带站点错误信息）。
async function loginOmn(user, pass) {
  const r = await httpRequest('POST', PANEL + '/api/v1/auth/login',
    { 'User-Agent': UA, 'Accept': 'application/json', 'Content-Type': 'application/json', 'Referer': PANEL + '/' },
    JSON.stringify({ email: user, password: pass }));
  const d = unwrap(r.json);
  if (r.status === 200 && d && d.access_token) return d;
  const msg = (r.json && (r.json.message || r.json.reason)) || (d && (d.message || d.reason)) || '';
  throw new Error('HTTP ' + r.status + (msg ? '：' + String(msg).slice(0, 120) : (r.text ? '：' + String(r.text).slice(0, 120) : '')));
}

// 用 refresh_token 换一对新令牌：POST /api/v1/auth/refresh {refresh_token}。
async function refreshOmn(rt) {
  const r = await httpRequest('POST', PANEL + '/api/v1/auth/refresh',
    { 'User-Agent': UA, 'Accept': 'application/json', 'Content-Type': 'application/json', 'Referer': PANEL + '/' },
    JSON.stringify({ refresh_token: rt }));
  const d = unwrap(r.json);
  if (r.status === 200 && d && d.access_token) return d;
  const msg = (r.json && (r.json.message || r.json.reason)) || '';
  throw new Error('HTTP ' + r.status + (msg ? '：' + String(msg).slice(0, 120) : ''));
}

export default async function (ctx) {
  const notifyOn = String(ctx.env.NOTIFY || 'true').toLowerCase() !== 'false';
  const notify = (title, body) => {
    if (!notifyOn) return;
    try { ctx.notify({ title: title, body: body }); } catch (e) { /* ignore */ }
  };

  let stored = {};
  try {
    stored = ctx.storage.getJSON('omn_session') || {};
  } catch (e) {
    stored = {};
  }

  const today = shanghaiToday();
  const credUser = String(ctx.env.USERNAME || '').trim();
  const credPass = String(ctx.env.PASSWORD || '');
  const hasCreds = !!(credUser && credPass);
  let loginTried = false;

  // 令牌：优先用抓到的，抓不到就用模块设置里手动填的。
  let token = String(stored.token || '').trim();
  let refreshToken = String(stored.refresh_token || '').trim();
  if (!token && ctx.env.TOKEN) token = String(ctx.env.TOKEN).trim().replace(/^Bearer\s+/i, '');
  const saveTokens = (d) => {
    token = String(d.access_token || '').trim();
    if (d.refresh_token) refreshToken = String(d.refresh_token).trim();
    stored.token = token;
    if (refreshToken) stored.refresh_token = refreshToken;
    try { ctx.storage.setJSON('omn_session', stored); } catch (e) { /* ignore */ }
  };
  // 先用 refresh_token 换新，不行再账号密码登录。成功返回 true。
  const renewToken = async () => {
    if (refreshToken) {
      try {
        saveTokens(await refreshOmn(refreshToken));
        return true;
      } catch (e) { /* 换新失败，落到登录 */ }
    }
    if (hasCreds) {
      loginTried = true;
      saveTokens(await loginOmn(credUser, credPass));
      return true;
    }
    return false;
  };
  if (!token) {
    let okRenew = false;
    try { okRenew = await renewToken(); } catch (e) {
      failOnce(ctx, stored, today, notify, 'OmniAI 账号密码登录失败：' + e.message + '。请检查模块设置里的账号密码。');
      return;
    }
    if (!okRenew) {
      notify('OmniAI 签到', '还没抓到登录令牌：请用 Egern 打开一次 OmniAI 站点（sub.omniai.cc，保持登录），会自动抓取令牌，之后每天自动签到。也可以在模块设置里填邮箱和密码自动登录。');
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
    'Authorization': 'Bearer ' + token,
    'Accept': 'application/json',
    'Referer': PANEL + '/checkin/',
  };

  // 先查状态：今天签过没有。
  let st;
  try {
    st = await httpRequest('GET', PANEL + '/api/checkin/status', headers);
  } catch (e) {
    failOnce(ctx, stored, today, notify, '查签到状态失败：' + e.message);
    return;
  }
  if (st.status === 401 || st.status === 403) {
    // 令牌过期：先换新/重新登录一次，再查一次状态。
    let okRenew = false;
    try { okRenew = await renewToken(); } catch (e) {
      failOnce(ctx, stored, today, notify, 'OmniAI 账号密码登录失败：' + e.message + '。请检查模块设置里的账号密码。');
      return;
    }
    if (okRenew) {
      headers.Authorization = 'Bearer ' + token;
      try {
        st = await httpRequest('GET', PANEL + '/api/checkin/status', headers);
      } catch (e) {
        failOnce(ctx, stored, today, notify, '查签到状态失败：' + e.message);
        return;
      }
    }
  }
  if (st.status === 401 || st.status === 403) {
    failOnce(ctx, stored, today, notify, hasCreds ? 'OmniAI 令牌已过期且自动登录未成功：请检查模块设置里的账号密码，或用 Egern 打开一次 OmniAI 站点重新抓取令牌。' : 'OmniAI 令牌已过期：请用 Egern 打开一次 OmniAI 站点重新抓取令牌，之后每天自动签到。也可以在模块设置里填邮箱和密码自动登录。');
    return;
  }
  const stData = unwrap(st.json);
  if (!stData || typeof stData.checked_in === 'undefined') {
    failOnce(ctx, stored, today, notify, '查签到状态返回格式不对：' + String(st.text).slice(0, 200));
    return;
  }
  if (stData.enabled === false) {
    failOnce(ctx, stored, today, notify, 'OmniAI 签到暂时关闭（站点侧暂停），明天再看。');
    return;
  }
  if (stData.checked_in) {
    stored.done_date = today;
    try { ctx.storage.setJSON('omn_session', stored); } catch (e) { /* ignore */ }
    return; // 今天已签过，不重复签
  }
  if (stData.can_checkin === false) {
    failOnce(ctx, stored, today, notify, 'OmniAI 今天暂时不能签到：' + String(stData.message || '站点未给出原因'));
    return;
  }

  // 没签就领取。
  let claim;
  try {
    claim = await httpRequest('POST', PANEL + '/api/checkin', headers, '');
  } catch (e) {
    failOnce(ctx, stored, today, notify, '签到请求失败：' + e.message);
    return;
  }
  if (claim.status === 401 || claim.status === 403) {
    let okRenew = false;
    try { okRenew = await renewToken(); } catch (e) {
      failOnce(ctx, stored, today, notify, 'OmniAI 账号密码登录失败：' + e.message + '。请检查模块设置里的账号密码。');
      return;
    }
    if (okRenew) {
      headers.Authorization = 'Bearer ' + token;
      try {
        claim = await httpRequest('POST', PANEL + '/api/checkin', headers, '');
      } catch (e) {
        failOnce(ctx, stored, today, notify, '签到请求失败：' + e.message);
        return;
      }
    }
  }
  if (claim.status === 401 || claim.status === 403) {
    failOnce(ctx, stored, today, notify, hasCreds ? 'OmniAI 令牌已过期且自动登录未成功：请检查模块设置里的账号密码，或用 Egern 打开一次 OmniAI 站点重新抓取令牌。' : 'OmniAI 令牌已过期：请用 Egern 打开一次 OmniAI 站点重新抓取令牌，之后每天自动签到。也可以在模块设置里填邮箱和密码自动登录。');
    return;
  }
  const claimData = unwrap(claim.json);

  // 回查一次状态确认到账（以状态接口为准，不只信领取响应）。
  let after = null;
  try {
    const st2 = await httpRequest('GET', PANEL + '/api/checkin/status', headers);
    after = unwrap(st2.json);
  } catch (e) { /* 回查失败就用领取响应判断 */ }
  const confirmed = (after && after.checked_in) || (claimData && claimData.checked_in === true);
  if (claim.status !== 200 || !confirmed) {
    failOnce(ctx, stored, today, notify, '签到未确认到账：' + String(claim.text).slice(0, 200));
    return;
  }

  stored.done_date = today;
  try { ctx.storage.setJSON('omn_session', stored); } catch (e) { /* ignore */ }
  const src = after || claimData || stData;
  const got = money(src.amount !== undefined ? src.amount : stData.amount);
  const streak = (typeof src.streak !== 'undefined') ? src.streak : stData.streak;
  const monthTotal = money(src.month_total !== undefined ? src.month_total : stData.month_total);
  const tomorrow = money(src.tomorrow_amount !== undefined ? src.tomorrow_amount : stData.tomorrow_amount);
  notify('OmniAI 签到', '签到成功' +
    (got ? '，领取 ' + got + ' 额度' : '') +
    (typeof streak !== 'undefined' && streak !== null ? '，连签 ' + streak + ' 天' : '') +
    (monthTotal ? '，本月累计 ' + monthTotal : '') +
    (tomorrow ? '；明日可领 ' + tomorrow : '') + '。');
}

// 失败一天只通知一次（按日期记）。
function failOnce(ctx, stored, today, notify, body) {
  if (stored.fail_date === today) return;
  stored.fail_date = today;
  try { ctx.storage.setJSON('omn_session', stored); } catch (e) { /* ignore */ }
  notify('OmniAI 签到', body);
}
