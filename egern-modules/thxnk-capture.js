// thxnk.cc 登录会话自动抓取（Egern 请求/响应脚本）
// 同一个文件挂两个入口：
//   http_request  匹配 ^https://thxnk\.cc/api/v1/ ：抓请求头里的 Cookie（登录会话，含 next_csrf）
//                 和 X-CSRF-Token（POST 请求带的 CSRF token）
//   http_response 匹配 ^https://thxnk\.cc/ ：抓响应头里的 Set-Cookie，
//                 服务端一轮换会话/CSRF 就立刻合进已存的会话里（不用等下一次请求才带上）
// 抓到的会话存在 ctx.storage 的 thxnk_session 里，定时签到脚本直接用，不用手动填。
// 注意：要看到请求头/响应头，需要对 thxnk.cc 开 MITM（模块里已配），且手机上已信任 Egern 证书。
// 只抓 thxnk.cc 这一个站，别的不碰。

// 从响应头里取 Set-Cookie（可能是多个值）。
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

// 把 Set-Cookie 合并进已存的 Cookie 字符串（按名字覆盖；空值或 Max-Age=0 表示删除）。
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

// 从 Cookie 字符串里取 next_csrf（服务端做 double-submit 校验时它和 Cookie 里的值必须一致）。
function csrfFromCookie(cookie) {
  const m = String(cookie || '').match(/(?:^|;\s*)next_csrf=([^;]+)/i);
  if (!m) return '';
  let v = '';
  try { v = decodeURIComponent(m[1].trim()); } catch (e) { v = m[1].trim(); }
  return /^[A-Za-z0-9_-]{1,256}$/.test(v) ? v : '';
}

export default async function (ctx) {
  // 抓取开关：模块设置里的“自动抓取会话”，默认开；关掉就什么都不抓，原样放行
  const captureOn = String(ctx.env.CAPTURE_ENABLED || 'true').toLowerCase() !== 'false';
  if (!captureOn) return;

  let stored = {};
  try {
    stored = ctx.storage.getJSON('thxnk_session') || {};
  } catch (e) {
    stored = {};
  }
  let changed = false;
  let responseUpdatedCookie = false;
  let responseSetCsrf = false;

  // 响应分支：服务端轮换会话/CSRF 时通过 Set-Cookie 下发，立刻合进已存会话。
  // 响应里的 Set-Cookie 是服务端刚给的最新值，比请求头里浏览器带的更权威，
  // 同一次调用里响应更新过 Cookie/CSRF 后，不再用请求头里的旧值覆盖它。
  if (ctx.response) {
    const merged = mergeSetCookie(stored.cookie, setCookieValues(ctx.response));
    if (merged.changed && merged.cookie !== stored.cookie) {
      stored.cookie = merged.cookie;
      responseUpdatedCookie = true;
      changed = true;
    }
    const csrf = csrfFromCookie(stored.cookie);
    if (csrf && csrf !== stored.csrf) {
      stored.csrf = csrf;
      responseSetCsrf = true;
      changed = true;
    }
  }

  // 请求分支：抓请求头里的 Cookie 和 X-CSRF-Token（浏览器带的当前会话）。
  if (ctx.request && !responseUpdatedCookie) {
    try {
      const cookie = ctx.request.headers.get('cookie');
      if (cookie && cookie !== stored.cookie) {
        stored.cookie = cookie;
        changed = true;
      }
    } catch (e) {
      // 读不到 Cookie，忽略
    }
  }
  if (ctx.request && !responseSetCsrf) {
    try {
      const csrf = ctx.request.headers.get('x-csrf-token');
      if (csrf && csrf !== stored.csrf) {
        stored.csrf = csrf;
        changed = true;
      }
    } catch (e) {
      // 读不到 CSRF token，忽略
    }
  }

  if (changed) {
    ctx.storage.setJSON('thxnk_session', stored);
    ctx.notify({ title: 'thxnk 签到', body: '已自动抓取到 thxnk 登录会话，之后每天 08:05 自动签到。' });
  }
  // 不返回任何东西，原样放行
}
