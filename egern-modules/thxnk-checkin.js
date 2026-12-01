// thxnk.cc 每日签到（Egern 定时脚本）
// 接口（来自 thxnk.cc 前端代码）：
//   GET  /api/v1/finance/wallet/me?limit=60&reference_type=finance.checkin
//        -> {ok, data:{wallet:{user_id, currency, balance_minor}, ledger:{items:[{reference_type, reason, reference_id, created_at, ...}], page:{next_cursor}}}}（需登录 Cookie）
//   POST /api/v1/finance/checkins  body {}  -> {ok, data:{checkin:{checkin_date, currency, reward_minor, created_at}, wallet:{...}, entry:{...}, idempotent}}
//        已签到过时返回 idempotent=true，不会重复发奖励
// 鉴权是 Cookie 会话 + CSRF：登录后浏览器会带 Cookie；非 GET 请求还要带 X-CSRF-Token（值就是 next_csrf 这个 Cookie 的值）。
// 登录本身只要账号+密码（前端代码里没有 Turnstile），但脚本不存密码，
// 而是用抓取脚本从浏览器的请求里抓 Cookie + X-CSRF-Token 存下来直接用；
// Cookie 过期时重新打开一次网站就会自动重新抓取。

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

export default async function (ctx) {
  const notifyOn = String(ctx.env.NOTIFY || 'true').toLowerCase() !== 'false';
  const notify = (title, body) => {
    if (notifyOn) ctx.notify({ title: title, body: body });
  };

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
      ctx.storage.setJSON('thxnk_session', { cookie: cookie, csrf: csrf });
    } else if (envCsrf && envCsrf !== csrf) {
      csrf = envCsrf;
      ctx.storage.setJSON('thxnk_session', { cookie: cookie, csrf: csrf });
    }
    if (!cookie) {
      notify('thxnk 签到失败', '还没抓到登录信息：装好模块后用 Egern 打开一次 thxnk.cc 网站（保持登录），再试一次。');
      return;
    }

    // 查钱包 + 签到账本，看今天签过没有
    let walletResp = await ctx.http.get(BASE + '/finance/wallet/me?limit=60&reference_type=finance.checkin', {
      headers: headersFor(cookie, csrf, false),
      timeout: 15000
    });
    if (walletResp.status === 401) {
      notify('thxnk 签到失败', '登录已过期：用 Egern 打开一次 thxnk.cc 网站（保持登录），重新抓取后再试。');
      return;
    }
    if (walletResp.status !== 200) {
      const t = await walletResp.text().catch(() => '');
      notify('thxnk 签到失败', '查状态失败（HTTP ' + walletResp.status + '）' + (t ? '：' + t.slice(0, 120) : ''));
      return;
    }
    const walletBody = await walletResp.json();
    if (!walletBody || walletBody.ok === false) {
      const msg = (walletBody && walletBody.error && walletBody.error.message) || '返回异常';
      notify('thxnk 签到失败', '查状态失败：' + String(msg).slice(0, 120));
      return;
    }
    const data = walletBody.data || {};
    const wallet = data.wallet || {};
    const items = (data.ledger && data.ledger.items) || [];
    const unit = currencyName(wallet.currency);
    const balanceText = '当前余额 ' + fmtMinor(wallet.balance_minor != null ? wallet.balance_minor : 0) + ' ' + unit;
    const today = todayStr();
    const already = items.some((it) => ledgerDate(it) === today);
    if (already) {
      notify('thxnk 签到', '今日已签到。' + balanceText);
      return;
    }

    // 没签就签
    const claim = await ctx.http.post(BASE + '/finance/checkins', {
      headers: headersFor(cookie, csrf, true),
      body: {},
      timeout: 15000
    });
    if (claim.status === 401) {
      notify('thxnk 签到失败', '登录已过期：用 Egern 打开一次 thxnk.cc 网站（保持登录），重新抓取后再试。');
      return;
    }
    if (claim.status !== 200) {
      const t = await claim.text().catch(() => '');
      notify('thxnk 签到失败', '签到失败（HTTP ' + claim.status + '）' + (t ? '：' + t.slice(0, 120) : ''));
      return;
    }
    const claimBody = await claim.json();
    if (!claimBody || claimBody.ok === false) {
      const msg = (claimBody && claimBody.error && claimBody.error.message) || '返回异常';
      notify('thxnk 签到失败', '签到失败：' + String(msg).slice(0, 120));
      return;
    }
    const cd = claimBody.data || {};
    if (cd.idempotent === true) {
      notify('thxnk 签到', '今日已签到。' + balanceText);
      return;
    }
    const reward = cd.checkin && cd.checkin.reward_minor != null ? fmtMinor(cd.checkin.reward_minor) : '';
    const w2 = cd.wallet || wallet;
    const unit2 = currencyName(w2.currency || wallet.currency);
    const bal2 = '当前余额 ' + fmtMinor(w2.balance_minor != null ? w2.balance_minor : 0) + ' ' + unit2;
    notify('thxnk 签到成功', '今日 +' + reward + ' ' + unit2 + '。' + bal2);
  } catch (e) {
    notify('thxnk 签到失败', '脚本出错：' + (e && e.message ? e.message : String(e)).slice(0, 200));
  }
}
