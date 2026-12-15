// Siri 大模型 Egern 原生版（对话/撰写/视觉文字回答）
// 协议格式依据 baby siri-llm（MIT）siri.mjs 的抓包格式重写，未套垫片。
export default async function (ctx) {
  const env = ctx.env || {};
  const relayURL = env.RelayURL || 'http://100.80.229.94:3065/v1';
  const relayKey = env.RelayKey || '';
  const model = env.RelayModel || 'WorkBuddy-国内版-deepseek-v4-pro';
  const maxTokens = parseInt(env.MaxTokens || '400', 10) || 400;
  if (env.EnableChat === '0') return undefined;

  let body;
  try { body = await ctx.request.json(); } catch { return undefined; }
  const messages = [];
  for (const item of Array.isArray(body?.input) ? body.input : []) {
    if (item?.type !== 'message' || !item.message) continue;
    const role = item.message.role === 'assistant' ? 'assistant' : 'user';
    const content = item.message.content;
    const parts = [];
    for (const part of typeof content === 'string' ? [{ text: content }] : Array.isArray(content) ? content : []) {
      if (part?.type === 'image_url' && typeof part.image_url?.url === 'string') {
        parts.push({ type: 'image_url', image_url: { url: part.image_url.url } });
      } else if (typeof part?.text === 'string' && part.text.trim()) {
        let t = part.text;
        if (role === 'assistant' && t.trimStart().startsWith('{')) {
          try { const j = JSON.parse(t); if (typeof j?.content === 'string') t = j.content; else if (typeof j?.body === 'string') t = j.body; } catch {}
        }
        parts.push({ type: 'text', text: t });
      }
    }
    if (parts.length) messages.push({ role, content: parts.length === 1 && parts[0].type === 'text' ? parts[0].text : parts });
  }
  if (!messages.length) return undefined;

  const key = body?.response_format?.json_schema?.content_property;
  const group = String(body?.configuration?.response_configuration_group_id ?? '');
  const compose = /^compose/i.test(group) || (typeof key === 'string' && key !== '' && key !== 'content');
  const contentKey = typeof key === 'string' && key ? key : compose ? 'body' : 'content';

  const sys = env.SystemPrompt || '你是 Siri 的大模型助手，简洁直接地回答用户的问题，用中文回答（用户用其他语言时跟随）。不要用 Markdown 标题和加粗。';
  let answer;
  try {
    const resp = await ctx.http.post(relayURL.replace(/\/+$/, '') + '/chat/completions', {
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + relayKey, 'Connection': 'close' },
      body: JSON.stringify({ model, max_tokens: maxTokens, messages: [{ role: 'system', content: sys }, ...messages] }),
      timeout: 60000,
    });
    const data = await resp.json();
    answer = data?.choices?.[0]?.message?.content || '';
    if (!answer) answer = '请求失败：模型没有返回内容（状态 ' + resp.status + '）';
  } catch (e) {
    answer = '请求失败：' + String(e?.message || e).slice(0, 120);
  }

  const lastUser = [...messages].reverse().find(m => m.role === 'user');
  const summary = Array.from(typeof lastUser?.content === 'string' ? lastUser.content : '对话').slice(0, 20).join('') || '对话';
  const uuid = () => 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
    const r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 0x3 | 0x8)).toString(16);
  });
  const sessionId = /\/v1\/sessions\/([^/?#]+)\/responses/.exec(ctx.request.url || '')?.[1];
  const sid = sessionId || ('sess_' + uuid());
  const rid = 'resp_' + uuid().replaceAll('-', '');
  const cid = 'choice_' + uuid();
  const now = Math.floor(Date.now() / 1000);
  const frame = (name, payload) => 'event: ' + name + '\ndata: ' + JSON.stringify({ [name]: payload, type: name }) + '\n\n';
  const textObj = v => ({ text: { annotations: [], value: v }, type: 'text' });
  const msgItem = content => ({ type: 'message', message: { role: 'assistant', content } });
  const continueUrl = 'https://m.qianwen.com/';
  const rest = compose
    ? ', "refinements":["改成更简洁的版本", "换成更正式的语气", "换成要点列表"]'
    : ', "suggestions":["", "", ""], "summary": ' + JSON.stringify(summary);
  const full = '{' + JSON.stringify(contentKey) + ':' + JSON.stringify(answer) + rest + '}';
  let sse = '';
  if (!sessionId) sse += frame('session.created', { expires_at: now + 600, expires_after: { seconds: 600, anchor: 'last_active_at' }, last_active_at: now, created_at: now, id: sid, object: 'session' });
  sse += frame('session.response.created', { notices: [], session_id: sid, created_at: now, model: 'qwenapp-apple-tqa', id: rid, choices: [], object: 'session.response' });
  sse += frame('session.response.choices[].added', { index: 0, choice: { output: [], id: cid, continue_url: continueUrl, status: 'incomplete' } });
  sse += frame('session.response.choices[].items[].added', { choice_index: 0, item: msgItem([]), index: 0 });
  sse += frame('session.response.choices[].items[].message.content[].added', { item_index: 0, choice_index: 0, index: 0, content: textObj('') });
  const chars = Array.from(full);
  for (let i = 0; i < chars.length; i += 40) {
    sse += frame('session.response.choices[].items[].message.content[].text.value.delta',
      { item_index: 0, choice_index: 0, content_index: 0, delta: chars.slice(i, i + 40).join('') });
  }
  sse += frame('session.response.choices[].items[].message.content[].text.value.done', { item_index: 0, choice_index: 0, content_index: 0, value: full });
  sse += frame('session.response.choices[].items[].message.content[].done', { item_index: 0, choice_index: 0, index: 0, content: textObj(full) });
  sse += frame('session.response.choices[].items[].done', { choice_index: 0, item: msgItem([textObj(full)]), index: 0 });
  const completed = { output: [msgItem([textObj(full)])], moderation: [], id: cid, continue_url: continueUrl, status: 'completed' };
  sse += frame('session.response.choices[].completed', { index: 0, choice: completed });
  sse += frame('session.response.choices[].done', { index: 0, choice: completed });
  sse += frame('session.response.done', { notices: [], session_id: sid, created_at: now, model: 'qwenapp-apple-tqa', id: rid, choices: [completed], object: 'session.response' });

  return ctx.respond({
    status: 200,
    headers: { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache', 'Content-Length': String(new TextEncoder().encode(sse).length), 'Connection': 'close' },
    body: sse,
  });
}
