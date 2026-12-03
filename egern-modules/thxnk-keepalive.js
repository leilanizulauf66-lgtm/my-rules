// thxnk.cc 会话保活（Egern 定时脚本）
// 每 4 小时用存的会话 ping 一次 /api/v1/auth/session，让服务端
// 觉得这个会话还在用（如果是按“多久没活动”过期，就能一直续着）。
// 顺便把响应里 Set-Cookie 轮换下来的新会话/CSRF 合进已存会话。
// 会话已死（401）时通知一次（一天只通知一次，换了新会话后重置），
// 提醒重新打开网站抓取。成功时不发通知，保持安静。
// 注意：保活只能续着还活着的会话，已经死了的会话救不回来，
// 必须重新打开一次网站抓取新会话。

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

function headersFor(cookie) {
  return {
    'Accept': 'application/json',
    'X-Requested-With': 'next-portal',
    'Origin': ORIGIN,
    'Referer': ORIGIN + '/dashboard',
    'User-Agent': UA,
    'Cookie': cookie
  };
}

function setCookieValues(resp) {
  try {
    const h = resp && resp.headers;
    if (!h) return [];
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
    return vals || [];
  } catch (e) {
    return [];
  }
}

function mergeSetCookie(cookie, setCookieVals) {
  const map = new Map();
  const order = [];
  String(cookie || '').split(';').forEach((part) => {
    const eq = part.indexOf('=');
    if (eq <= 0) return;
    const name = part.slice(0, eq).trim();
    const value = part.slice(eq + 1).trim();
    if (!name) return;
    if (!map.has(name)) order.push(name);
    map.set(name, value);
  });
  let changed = false;
  for (const sc of setCookieVals || []) {
    const s = String(sc);
    const semi = s.indexOf(';');
    const nv = (semi === -1 ? s : s.slice(0, semi)).trim();
    const eq = nv.indexOf('=');
    if (eq <= 0) continue;
    const name = nv.slice(0, eq).trim();
    const value = nv.slice(eq + 1).trim();
    const del = value === '' || /(?:^|;\s*)Max-Age=0(?:;|$)/i.test(s);
    if (del) {
      if (map.has(name)) {
        map.delete(name);
        const oi = order.indexOf(name);
        if (oi !== -1) order.splice(oi, 1);
        changed = true;
      }
    } else if (map.get(name) !== value) {
      if (!map.has(name)) order.push(name);
      map.set(name, value);
      changed = true;
    }
  }
  return { cookie: order.map((n) => n + '=' + map.get(n)).join('; '), changed: changed };
}

function csrfFromCookie(cookie) {
  const m = String(cookie || '').match(/(?:^|;\s*)next_csrf=([^;]+)/i);
  if (!m) return '';
  let v = '';
  try { v = decodeURIComponent(m[1].trim()); } catch (e) { v = m[1].trim(); }
  return /^[A-Za-z0-9_-]{1,256}$/.test(v) ? v : '';
}

export default async function (ctx) {
  try {
    let stored = {};
    try { stored = ctx.storage.getJSON('thxnk_session') || {}; } catch (e) { stored = {}; }
    const cookie = stored.cookie || '';
    if (!cookie) return; // 还没抓到会话，签到脚本会提示，这里不打扰

    let r;
    try {
      r = await ctx.http.get(BASE + '/auth/session', {
        headers: headersFor(cookie),
        timeout: 15000
      });
    } catch (e) {
      return; // 网络问题，下次保活再试，不通知
    }
    if (r.status === 401) {
      // 会话已死：一天只通知一次；换了新会话（cookie 变了）后重置标记
      const today = todayStr();
      const prefix = String(cookie).slice(0, 32);
      let flag = {};
      try { flag = ctx.storage.getJSON('thxnk_keepalive') || {}; } catch (e) { flag = {}; }
      if (flag.dead_cookie !== prefix) {
        flag = {};
      }
      if (flag.dead_date === today) return;
      flag.dead_date = today;
      flag.dead_cookie = prefix;
      try { ctx.storage.setJSON('thxnk_keepalive', flag); } catch (e) { /* ignore */ }
      const notifyOn = String(ctx.env.NOTIFY || 'true').toLowerCase() !== 'false';
      if (notifyOn) {
        ctx.notify({ title: 'thxnk 会话已过期', body: '保活发现登录已过期：用 Egern 打开一次 thxnk.cc 网站（保持登录），重新抓取后明天签到才能正常。' });
      }
      return;
    }
    if (r.status !== 200) return; // 其他状态码不处理，下次再试
    // 会话还活着：把响应里轮换下来的 Set-Cookie 合进来（会话/CSRF 可能已更新）
    const merged = mergeSetCookie(stored.cookie, setCookieValues(r));
    let newCookie = stored.cookie;
    let newCsrf = stored.csrf || '';
    if (merged.changed) {
      newCookie = merged.cookie;
    }
    const csrf = csrfFromCookie(newCookie);
    if (csrf && csrf !== newCsrf) {
      newCsrf = csrf;
    }
    if (newCookie !== stored.cookie || newCsrf !== stored.csrf) {
      try { ctx.storage.setJSON('thxnk_session', { cookie: newCookie, csrf: newCsrf }); } catch (e) { /* ignore */ }
    }
    // 成功保活，不发通知
  } catch (e) {
    // 保活脚本自己出错也不打扰，下次再试
  }
}
