// Solare 每日奖励领取（Egern 定时/手动脚本）
// 目的：走手机直连出口（policy DIRECT）调接口领取，避开机房 IP 的 hCaptcha 图片题。
// 流程：GET /api/session 取 csrf+cookie → POST /api/auth/login 登录 →
// 再 GET /api/session → POST /api/billing/daily 领取。
// 若接口仍返回 action_check，通知里会写明，说明直连出口也被要求人机验证。

const BASE = 'https://me.solare.cc';
const UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Mobile/15E148 Safari/604.1';

function shanghaiToday() {
  const now = new Date(Date.now() + 8 * 3600 * 1000);
  return now.getUTCFullYear() + '-' +
    String(now.getUTCMonth() + 1).padStart(2, '0') + '-' +
    String(now.getUTCDate()).padStart(2, '0');
}

export default async function (ctx) {
  const notify = (body) => { try { ctx.notify({ title: 'Solare 签到', body }); } catch (e) {} };
  const user = String(ctx.env.USERNAME || '').trim();
  const pass = String(ctx.env.PASSWORD || '');
  if (!user || !pass) { notify('请先在模块设置里填 Solare 用户名和密码。'); return; }

  let stored = {};
  try { stored = ctx.storage.getJSON('solare_state') || {}; } catch (e) {}
  const today = shanghaiToday();
  const isScheduled = !!ctx.cron;
  if (isScheduled && stored.done_date === today) return;

  const jar = {};
  const cookieHeader = () => Object.keys(jar).map(k => k + '=' + jar[k]).join('; ');
  const absorbCookies = (headers) => {
    try {
      let vals = [];
      if (headers && typeof headers.getSetCookie === 'function') vals = headers.getSetCookie();
      else if (headers && typeof headers.get === 'function') {
        const v = headers.get('set-cookie');
        if (v) vals = [v];
      }
      for (const sc of vals) {
        // 一条里可能拼了多个 cookie，按「, 名字=」粗分
        const parts = String(sc).split(/,(?=\s*[A-Za-z0-9_\-]+=)/);
        for (const p of parts) {
          const m = p.match(/^\s*([A-Za-z0-9_\-]+)=([^;]*)/);
          if (m) jar[m[1]] = m[2].trim();
        }
      }
    } catch (e) {}
  };

  async function call(method, path, body, csrf) {
    const headers = { 'User-Agent': UA, 'Accept': 'application/json', 'Referer': BASE + '/store' };
    const ck = cookieHeader();
    if (ck) headers['Cookie'] = ck;
    if (method !== 'GET') headers['X-CSRF-Token'] = csrf || '';
    const opts = { headers, timeout: 30000, policy: 'DIRECT' };
    if (body !== undefined) { headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body); }
    let resp;
    try {
      resp = method === 'GET' ? await ctx.http.get(BASE + path, opts)
                               : await ctx.http.post(BASE + path, opts);
    } catch (e) {
      // DIRECT 策略名不被接受时退回默认出口再试一次
      delete opts.policy;
      resp = method === 'GET' ? await ctx.http.get(BASE + path, opts)
                               : await ctx.http.post(BASE + path, opts);
    }
    absorbCookies(resp.headers);
    let json = null;
    try { json = await resp.json(); } catch (e) {}
    return { status: resp.status, json };
  }

  try {
    let r = await call('GET', '/api/session');
    let csrf = (r.json && r.json.csrf) || '';
    r = await call('POST', '/api/auth/login', { login: user, password: pass }, csrf);
    if (r.status !== 200) { notify('登录失败 HTTP ' + r.status + '：' + JSON.stringify(r.json || {}).slice(0, 150)); return; }
    r = await call('GET', '/api/session');
    csrf = (r.json && r.json.csrf) || csrf;
    if (!r.json || !r.json.user) { notify('登录后会话里没有用户，cookie 可能没带上。'); return; }

    r = await call('POST', '/api/billing/daily', undefined, csrf);
    const j = r.json || {};
    if (r.status === 200 && j.claimed) {
      stored.done_date = today;
      try { ctx.storage.setJSON('solare_state', stored); } catch (e) {}
      notify('领取成功，+' + (j.claimed.amount != null ? j.claimed.amount : '?') + ' Sun。');
      return;
    }
    const text = JSON.stringify(j);
    if (/already|已领取|next_at|cooldown/i.test(text)) {
      stored.done_date = today;
      try { ctx.storage.setJSON('solare_state', stored); } catch (e) {}
      notify('今天已经领取过了。');
      return;
    }
    if (j.code === 'action_check') {
      notify('直连出口仍被要求人机验证（action_check），接口领取走不通，需手动点领取。');
      return;
    }
    notify('领取返回 HTTP ' + r.status + '：' + text.slice(0, 200));
  } catch (e) {
    notify('请求失败：' + String(e && e.message || e).slice(0, 200));
  }
}
