// Siri 大模型（账号名）Egern 原生极简版：直接返回模型名，不跑原版脚本。
export default async function (ctx) {
  const env = ctx.env || {};
  if (String(env.EnableAccount == null ? '1' : env.EnableAccount) === '0') return undefined;
  const provider = String(env.Provider || 'relay');
  const modelMap = {
    relay: env.RelayModel, grok: env.GrokModel, claude: env.ClaudeModel,
    openai: env.OpenAIModel, gemini: env.GeminiModel, deepseek: env.DeepSeekModel,
  };
  const model = String(modelMap[provider] || env.RelayModel || 'Siri 大模型');
  let name = String(env.AccountText || '{model}');
  name = name.replace('{provider}', provider).replace('{model}', model).replace('{balance}', '').replace(/\s*·\s*$/, '').trim() || model;
  ctx.respond({
    status: 200,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify({ id: '0', name: name }),
  });
  return undefined;
}
