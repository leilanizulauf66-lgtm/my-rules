// thxnk.cc 每日签到（Egern 定时脚本）
// 接口（来自 thxnk.cc 前端代码）：
//   GET  /api/v1/finance/wallet/me?limit=60&reference_type=finance.checkin
//        -> {ok, data:{wallet:{user_id, currency, balance_minor}, ledger:{items:[{reference_type, reason, reference_id, created_at, ...}], page:{next_cursor}}}}（需登录 Cookie）
//   POST /api/v1/finance/checkins  body {}  -> {ok, data:{checkin:{checkin_date, currency, reward_minor, created_at}, wallet:{...}, entry:{...}, idempotent}}
//        已签到过时返回 idempotent=true，不会重复发奖励
// 鉴权是 Cookie 会话 + CSRF：登录后浏览器会带 Cookie；非 GET 请求还要带 X-CSRF-Token（值就是 next_csrf 这个 Cookie 的值）。
// 默认用抓取脚本从浏览器的请求里抓 Cookie + X-CSRF-Token 存下来直接用；
// Cookie 过期时重新打开一次网站就会自动重新抓取。
// 2026-12-07 起支持账号密码自动登录：模块设置里填了 USERNAME/PASSWORD 后，
// 没会话或会话过期（401）时脚本直接 POST /api/v1/auth/login
// {account_name, password, device_id} 登录拿新会话（Set-Cookie: next_session + next_csrf，
// 字段名来自站点前端代码，已实测登录成功）；没填时维持原来的抓取方式。
//
// CSRF token 会过期：服务端会轮换 next_csrf，浏览器每次请求都从
// document.cookie 里现取新鲜值（过期时报错就是“页面验证已失效，请刷新后重试”）。
// 所以脚本存的快照隔夜就可能失效（2026-12-02 08:05 首次自动签到就因此 403）。
// 修复：签到前先刷新一次（从 /auth/session、首页响应的 Set-Cookie 里拿
// 新鲜的 next_csrf），再去签到；wallet/me 响应里带了新的也换上；POST
// 仍报 CSRF 无效时再刷新一次、重试一次；还不行就通知重新打开网站抓取。
// （2026-12-02 James 要求：两个模块都要在签到前先刷新最新 token 再签到。）

const BASE = 'https://thxnk.cc/api/v1';
const ORIGIN = 'https://thxnk.cc';
const UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';

function todayStr() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return y + '-' + m + '-' + day;
}

function fmtMinor(minor) {
  const v = Number(minor);
  if (!isFinite(v)) return '0.00';
  return (v / 100).toFixed(2);
}

function currencyName(c) {
  if (!c) return '只因';
  const t = String(c).trim();
  if (t === '' || t.toUpperCase() === 'TOKEN') return '只因';
  return t;
}

// 账本里一条签到记录对应的日期：reference_id 是 YYYY-MM-DD 就用它，否则用 created_at 的日期部分
function ledgerDate(item) {
  if (!item) return '';
  if (item.reference_type === 'finance.checkin' || item.reason === 'finance.checkin_reward') {
    if (item.reference_id && /^\d{4}-\d{2}-\d{2}$/.test(item.reference_id)) return item.reference_id;
    if (item.created_at) return String(item.created_at).slice(0, 10);
  }
  return '';
}

function headersFor(cookie, csrf, withBody) {
  const h = {
    'Accept': 'application/json',
    'X-Requested-With': 'next-portal',
    'Origin': ORIGIN,
    'Referer': ORIGIN + '/dashboard',
    'User-Agent': UA
  };
  if (cookie) h['Cookie'] = cookie;
  if (withBody) h['Content-Type'] = 'application/json';
  if (withBody && csrf) h['X-CSRF-Token'] = csrf;
  return h;
}

// 从响应的 Set-Cookie 里取新鲜的 next_csrf。Egern 的响应 headers 是
// Headers 对象，Set-Cookie 是多值头，用 getAll 取最全；取不到或格式
// 不对就返回 ''（调用方回落到存的 token）。token 格式按前端代码的
// /^[A-Za-z0-9_-]{1,256}$/ 校验。
function csrfFromSetCookie(resp) {
  try {
    const h = resp && resp.headers;
    if (!h) return '';
    let vals = [];
    try {
      if (typeof h.getAll === 'function') {
        vals = h.getAll('set-cookie') || [];
      }
    } catch (e) { /* ignore */ }
    if (!vals || vals.length === 0) {
      try {
        const v = h['set-cookie'];
        if (Array.isArray(v)) vals = v;
        else if (typeof v === 'string' && v) vals = [v];
      } catch (e) { /* ignore */ }
    }
    if ((!vals || vals.length === 0) && typeof h.get === 'function') {
      try {
        const v = h.get('set-cookie');
        if (v) vals = [v];
      } catch (e) { /* ignore */ }
    }
    for (const sc of vals) {
      const m = String(sc).match(/(?:^|;\s*)next_csrf=([^;]+)/i);
      if (!m) continue;
      let v = '';
      try { v = decodeURIComponent(m[1].trim()); } catch (e) { v = m[1].trim(); }
      if (/^[A-Za-z0-9_-]{1,256}$/.test(v)) return v;
    }
  } catch (e) { /* ignore */ }
  return '';
}

// 从响应的全部 Set-Cookie 里拼一个 Cookie 头（每条只取 name=value 部分）。
function jarFromSetCookie(resp) {
  try {
    const h = resp && resp.headers;
    if (!h) return '';
    let vals = [];
    try {
      if (typeof h.getAll === 'function') vals = h.getAll('set-cookie') || [];
    } catch (e) { /* ignore */ }
    if (!vals || vals.length === 0) {
      try {
        const v = h['set-cookie'];
        if (Array.isArray(v)) vals = v;
        else if (typeof v === 'string' && v) vals = [v];
      } catch (e) { /* ignore */ }
    }
    if ((!vals || vals.length === 0) && typeof h.get === 'function') {
      try {
        const v = h.get('set-cookie');
        if (v) vals = [v];
      } catch (e) { /* ignore */ }
    }
    const pairs = [];
    for (const sc of vals) {
      const first = String(sc).split(';')[0].trim();
      if (first && first.indexOf('=') > 0) pairs.push(first);
    }
    return pairs.join('; ');
  } catch (e) { return ''; }
}

// 账号密码登录：POST /api/v1/auth/login {account_name, password, device_id}。
// device_id 首次随机生成后存进 thxnk_session 复用（站点按设备识别，频繁换新设备不好）。
// 成功返回 {cookie, csrf}；失败抛 Error（带站点错误信息）。
async function loginThxnk(ctx, stored) {
  const user = String(ctx.env.USERNAME || '').trim();
  const pass = String(ctx.env.PASSWORD || '');
  if (!user || !pass) throw new Error('未填账号密码');
  let deviceId = (stored && stored.device_id) || '';
  if (!deviceId) {
    deviceId = 'egern-' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
  }
  const r = await ctx.http.post(BASE + '/auth/login', {
    headers: headersFor('', '', true),
    body: { account_name: user, password: pass, device_id: deviceId },
    timeout: 15000
  });
  let body = null;
  try { body = await r.json(); } catch (e) { body = null; }
  if (r.status !== 200 || !body || body.ok === false) {
    const msg = (body && body.error && body.error.message) || '';
    throw new Error('HTTP ' + r.status + (msg ? '：' + String(msg).slice(0, 120) : ''));
  }
  const jar = jarFromSetCookie(r);
  if (!jar) throw new Error('登录成功但响应里没有会话 Cookie');
  let csrf = csrfFromSetCookie(r);
  if (!csrf) {
    const mm = jar.match(/(?:^|;\s*)next_csrf=([^;]+)/i);
    if (mm) csrf = mm[1].trim();
  }
  try {
    const cur = ctx.storage.getJSON('thxnk_session') || {};
    cur.device_id = deviceId;
    ctx.storage.setJSON('thxnk_session', cur);
  } catch (e) { /* ignore */ }
  return { cookie: jar, csrf: csrf };
}

// 把 Cookie 头里的 next_csrf 换成新鲜值。服务端做 double-submit 校验时，
// 请求头里的 token 必须和 Cookie 里的一致，否则还是 403。
function cookieWithCsrf(cookie, fresh) {
  const c = String(cookie || '');
  if (!fresh) return c;
  if (/(?:^|;\s*)next_csrf=/.test(c)) {
    return c.replace(/(next_csrf=)[^;]*/i, '$1' + fresh);
  }
  return c ? c + '; next_csrf=' + fresh : 'next_csrf=' + fresh;
}

// 拿新鲜 CSRF：先试 /api/v1/auth/session（站里加载时调的会话接口），
// 再试首页 HTML。任一响应的 Set-Cookie 里有 next_csrf 就返回它，
// 都没有返回 ''。会话已死（401）也返回 ''，由调用方按登录过期处理。
async function refreshCsrf(ctx, cookie) {
  const urls = [BASE + '/auth/session', ORIGIN + '/'];
  for (const u of urls) {
    try {
      const r = await ctx.http.get(u, {
        headers: headersFor(cookie, '', false),
        timeout: 15000
      });
      if (r.status === 401) return '';
      const v = csrfFromSetCookie(r);
      if (v) return v;
      try { await r.text().catch(() => ''); } catch (e) { /* ignore */ }
    } catch (e) { /* try next url */ }
  }
  return '';
}

// POST 一次签到，返回 {status, body, raw}（body 解析失败时为 null）。
async function postCheckin(ctx, cookie, csrf) {
  const r = await ctx.http.post(BASE + '/finance/checkins', {
    headers: headersFor(cookie, csrf, true),
    body: {},
    timeout: 15000
  });
  let raw = '';
  try { raw = await r.text(); } catch (e) { raw = ''; }
  let body = null;
  try { body = raw ? JSON.parse(raw) : null; } catch (e) { body = null; }
  return { status: r.status, body: body, raw: raw };
}

function isCsrfInvalid(res) {
  if (!res) return false;
  if (res.status === 403) return true;
  const code = res.body && res.body.error && res.body.error.code;
  return code === 'security.csrf_invalid';
}
// ---- 共享签到时间门（2026-12-02：和机器人签到同一个时间） ----
// 机器人每天 08:00-12:00 随机一个共享时间（VPS 上生成），发布在：
//   https://raw.githubusercontent.com/leilanizulauf66-lgtm/my-rules/main/egern-modules/checkin-time.json
// 定时任务（schedule，ctx.cron 有值）每 5 分钟轮询一次，到点才签；
// 手动点“立即签到”（generic，ctx.cron 是 undefined）直接签，不等时间。
const CHECKIN_TIME_URL = 'https://raw.githubusercontent.com/leilanizulauf66-lgtm/my-rules/main/egern-modules/checkin-time.json';

function shanghaiTodayStr() {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  } catch (e) {
    return new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
  }
}
function shanghaiHM() {
  try {
    return new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date());
  } catch (e) {
    const d = new Date(Date.now() + 8 * 3600 * 1000);
    return String(d.getUTCHours()).padStart(2, '0') + ':' + String(d.getUTCMinutes()).padStart(2, '0');
  }
}
// 定时任务的共享时间门。返回 true = 现在可以签；false = 还没到点/今天已签，静默等下一次轮询。
async function sharedTimeGate(ctx, SCHED_KEY) {
  const today = shanghaiTodayStr();
  let st = {};
  try { st = ctx.storage.getJSON(SCHED_KEY) || {}; } catch (e) { st = {}; }
  if (st.done_date === today) return false;
  let when = null;
  if (st.date === today && st.when) {
    when = st.when;
  } else {
    try {
      const r = await ctx.http.get(CHECKIN_TIME_URL, { timeout: 10000 });
      if (r && r.status === 200) {
        const j = await r.json();
        if (j && j.date === today && j.when) {
          when = j.when;
          st.date = today; st.when = when;
          try { ctx.storage.setJSON(SCHED_KEY, st); } catch (e) { /* ignore */ }
        }
      }
    } catch (e) { /* ignore */ }
  }
  if (!when) return shanghaiHM() >= '11:30';
  const whenMs = Date.parse(when);
  if (!isFinite(whenMs)) return shanghaiHM() >= '11:30';
  return Date.now() >= whenMs;
}
function markSchedDone(ctx, SCHED_KEY) {
  try {
    const st = ctx.storage.getJSON(SCHED_KEY) || {};
    st.done_date = shanghaiTodayStr();
    ctx.storage.setJSON(SCHED_KEY, st);
  } catch (e) { /* ignore */ }
}
function schedFailNotifiedToday(ctx, SCHED_KEY) {
  try {
    const st = ctx.storage.getJSON(SCHED_KEY) || {};
    return st.fail_date === shanghaiTodayStr();
  } catch (e) { return false; }
}
function markSchedFailNotified(ctx, SCHED_KEY) {
  try {
    const st = ctx.storage.getJSON(SCHED_KEY) || {};
    st.fail_date = shanghaiTodayStr();
    ctx.storage.setJSON(SCHED_KEY, st);
  } catch (e) { /* ignore */ }
}


export default async function (ctx) {
  const notifyOn = String(ctx.env.NOTIFY || 'true').toLowerCase() !== 'false';
  const notify = (title, body) => {
    if (notifyOn) ctx.notify({ title: title, body: body });
  };
  const saveSession = (cookie, csrf) => {
    try {
      const cur = ctx.storage.getJSON('thxnk_session') || {};
      cur.cookie = cookie;
      cur.csrf = csrf;
      ctx.storage.setJSON('thxnk_session', cur);
    } catch (e) { /* ignore */ }
  };

  const SCHED_KEY = 'thxnk_sched';
  const isScheduled = typeof ctx.cron === 'string' && !!ctx.cron;
  const notifyFail = (title, body) => {
    if (!isScheduled) { notify(title, body); return; }
    if (schedFailNotifiedToday(ctx, SCHED_KEY)) return;
    markSchedFailNotified(ctx, SCHED_KEY);
    notify(title, body);
  };
  if (isScheduled) {
    let go = false;
    try { go = await sharedTimeGate(ctx, SCHED_KEY); } catch (e) { go = false; }
    if (!go) return;
  }

  try {
    // 取会话：优先用模块 Env 里填的（用户更新后以 Env 为准），否则用抓取存下来的
    let stored = ctx.storage.getJSON('thxnk_session') || {};
    let cookie = stored.cookie || '';
    let csrf = stored.csrf || '';
    const envCookie = (ctx.env.COOKIE || '').trim();
    const envCsrf = (ctx.env.CSRF_TOKEN || '').trim();
    if (envCookie && envCookie !== cookie) {
      cookie = envCookie;
      csrf = envCsrf || csrf;
      saveSession(cookie, csrf);
    } else if (envCsrf && envCsrf !== csrf) {
      csrf = envCsrf;
      saveSession(cookie, csrf);
    }
    const credUser = String(ctx.env.USERNAME || '').trim();
    const credPass = String(ctx.env.PASSWORD || '');
    const hasCreds = !!(credUser && credPass);
    let loginTried = false;
    const doLogin = async () => {
      loginTried = true;
      const s = await loginThxnk(ctx, stored);
      cookie = s.cookie;
      if (s.csrf) csrf = s.csrf;
      saveSession(cookie, csrf);
    };
    if (!cookie) {
      if (hasCreds) {
        try {
          await doLogin();
        } catch (e) {
          notifyFail('thxnk 签到失败', '账号密码登录失败：' + (e && e.message ? e.message : String(e)).slice(0, 150) + '。请检查模块设置里的账号密码。');
          return;
        }
      } else {
        notifyFail('thxnk 签到失败', '还没抓到登录信息：装好模块后用 Egern 打开一次 thxnk.cc 网站（保持登录），再试一次。也可以在模块设置里填账号密码自动登录。');
        return;
      }
    }

    // 签到前先刷新一次 CSRF：从 /auth/session、首页响应的 Set-Cookie 里拿
    // 新鲜的 next_csrf（服务端做 double-submit 校验，Cookie 里的值也要同步换）。
    // 拿不到就用存的 token 继续（可能还有效），POST 会再按 403 处理。
    try {
      const v0 = await refreshCsrf(ctx, cookie);
      if (v0 && v0 !== csrf) {
        csrf = v0;
        cookie = cookieWithCsrf(cookie, v0);
        saveSession(cookie, csrf);
      }
    } catch (e) { /* 刷新失败不阻塞，继续用存的 token 试 */ }

    // 查钱包 + 签到账本，看今天签过没有
    let walletResp = await ctx.http.get(BASE + '/finance/wallet/me?limit=60&reference_type=finance.checkin', {
      headers: headersFor(cookie, csrf, false),
      timeout: 15000
    });
    if (walletResp.status === 401 && hasCreds && !loginTried) {
      // 会话过期：有账号密码就自动重新登录一次，再查一次钱包。
      try {
        await doLogin();
        const v1 = await refreshCsrf(ctx, cookie);
        if (v1 && v1 !== csrf) {
          csrf = v1;
          cookie = cookieWithCsrf(cookie, v1);
          saveSession(cookie, csrf);
        }
        walletResp = await ctx.http.get(BASE + '/finance/wallet/me?limit=60&reference_type=finance.checkin', {
          headers: headersFor(cookie, csrf, false),
          timeout: 15000
        });
      } catch (e) {
        notifyFail('thxnk 签到失败', '账号密码登录失败：' + (e && e.message ? e.message : String(e)).slice(0, 150) + '。请检查模块设置里的账号密码。');
        return;
      }
    }
    if (walletResp.status === 401) {
      notifyFail('thxnk 签到失败', hasCreds ? '登录已过期且自动登录未成功：请检查模块设置里的账号密码，或用 Egern 打开一次 thxnk.cc 网站重新抓取。' : '登录已过期：用 Egern 打开一次 thxnk.cc 网站（保持登录），重新抓取后再试。');
      return;
    }
    if (walletResp.status !== 200) {
      const t = await walletResp.text().catch(() => '');
      notifyFail('thxnk 签到失败', '查状态失败（HTTP ' + walletResp.status + '）' + (t ? '：' + t.slice(0, 120) : ''));
      return;
    }
    const walletBody = await walletResp.json();
    if (!walletBody || walletBody.ok === false) {
      const msg = (walletBody && walletBody.error && walletBody.error.message) || '返回异常';
      notifyFail('thxnk 签到失败', '查状态失败：' + String(msg).slice(0, 120));
      return;
    }
    // wallet/me 的响应里可能带了新鲜的 next_csrf（服务端轮换），有就换上，
    // Cookie 头里的也同步换掉（double-submit 校验要求两者一致）
    const freshFromWallet = csrfFromSetCookie(walletResp);
    if (freshFromWallet && freshFromWallet !== csrf) {
      csrf = freshFromWallet;
      cookie = cookieWithCsrf(cookie, freshFromWallet);
      saveSession(cookie, csrf);
    }
    const data = walletBody.data || {};
    const wallet = data.wallet || {};
    const items = (data.ledger && data.ledger.items) || [];
    const unit = currencyName(wallet.currency);
    const balanceText = '当前余额 ' + fmtMinor(wallet.balance_minor != null ? wallet.balance_minor : 0) + ' ' + unit;
    const today = todayStr();
    const already = items.some((it) => ledgerDate(it) === today);
    if (already) {
      markSchedDone(ctx, SCHED_KEY);
      notify('thxnk 签到', '今日已签到。' + balanceText);
      return;
    }

    // 没签就签：先保证 CSRF 是新鲜的（存的快照隔夜可能过期）
    if (!csrf) {
      const v = await refreshCsrf(ctx, cookie);
      if (v) {
        csrf = v;
        cookie = cookieWithCsrf(cookie, v);
        saveSession(cookie, csrf);
      }
    }
    let claim = await postCheckin(ctx, cookie, csrf);
    if (isCsrfInvalid(claim)) {
      // token 过期：再刷新一次拿新鲜的，重试一次
      const v = await refreshCsrf(ctx, cookie);
      if (v && v !== csrf) {
        csrf = v;
        cookie = cookieWithCsrf(cookie, v);
        saveSession(cookie, csrf);
        claim = await postCheckin(ctx, cookie, csrf);
      }
    }
    if (claim.status === 401) {
      notifyFail('thxnk 签到失败', '登录已过期：用 Egern 打开一次 thxnk.cc 网站（保持登录），重新抓取后再试。');
      return;
    }
    if (claim.status !== 200) {
      if (isCsrfInvalid(claim)) {
        notifyFail('thxnk 签到失败', 'CSRF 验证已过期：用 Egern 打开一次 thxnk.cc 网站（保持登录），重新抓取会话后再点“立即签到”。');
      } else {
        notifyFail('thxnk 签到失败', '签到失败（HTTP ' + claim.status + '）' + (claim.raw ? '：' + claim.raw.slice(0, 120) : ''));
      }
      return;
    }
    const claimBody = claim.body;
    if (!claimBody || claimBody.ok === false) {
      const code = claimBody && claimBody.error && claimBody.error.code;
      if (code === 'security.csrf_invalid') {
        notifyFail('thxnk 签到失败', 'CSRF 验证已过期：用 Egern 打开一次 thxnk.cc 网站（保持登录），重新抓取会话后再点“立即签到”。');
      } else {
        const msg = (claimBody && claimBody.error && claimBody.error.message) || '返回异常';
        notifyFail('thxnk 签到失败', '签到失败：' + String(msg).slice(0, 120));
      }
      return;
    }
    const cd = claimBody.data || {};
    if (cd.idempotent === true) {
      markSchedDone(ctx, SCHED_KEY);
      notify('thxnk 签到', '今日已签到。' + balanceText);
      return;
    }
    const reward = cd.checkin && cd.checkin.reward_minor != null ? fmtMinor(cd.checkin.reward_minor) : '';
    const w2 = cd.wallet || wallet;
    const unit2 = currencyName(w2.currency || wallet.currency);
    const bal2 = '当前余额 ' + fmtMinor(w2.balance_minor != null ? w2.balance_minor : 0) + ' ' + unit2;
    markSchedDone(ctx, SCHED_KEY);
    notify('thxnk 签到成功', '今日 +' + reward + ' ' + unit2 + '。' + bal2);
  } catch (e) {
    notifyFail('thxnk 签到失败', '脚本出错：' + (e && e.message ? e.message : String(e)).slice(0, 200));
  }
}
