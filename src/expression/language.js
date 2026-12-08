/**
 * LLM 客户端层：只用 Node 内置 fetch，不引入第三方 SDK。
 * 兼容所有 OpenAI Chat Completions 协议的服务（DeepSeek / OpenAI / Moonshot / Ollama / 自建网关）。
 *
 * 设计边界：
 * - 模型只负责「感知」与「措辞」，不负责状态决策；状态全部由 asm/pm/rm/tma 的确定性代码计算。
 * - 无密钥、超时、限流、返回结构异常时一律回退到规则抽取器，不阻断对话。
 */

export class LlmError extends Error {
  constructor(message, { status = null, body = null, kind = 'request' } = {}) {
    super(message);
    this.name = 'LlmError';
    this.status = status;
    this.body = body;
    this.kind = kind;
  }
}

export const PROVIDER_PRESETS = {
  deepseek: {
    label: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
    apiKeyEnv: 'DEEPSEEK_API_KEY',
    requiresKey: true,
    jsonMode: true,
  },
  openai: {
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
    apiKeyEnv: 'OPENAI_API_KEY',
    requiresKey: true,
    jsonMode: true,
  },
  moonshot: {
    label: 'Moonshot',
    baseUrl: 'https://api.moonshot.cn/v1',
    model: 'moonshot-v1-8k',
    apiKeyEnv: 'MOONSHOT_API_KEY',
    requiresKey: true,
    jsonMode: false,
  },
  zhipu: {
    label: '智谱 GLM',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    model: 'glm-4-flash',
    apiKeyEnv: 'ZHIPU_API_KEY',
    requiresKey: true,
    jsonMode: false,
  },
  ollama: {
    label: 'Ollama（本地）',
    baseUrl: 'http://127.0.0.1:11434/v1',
    model: 'qwen2.5:7b',
    apiKeyEnv: 'OLLAMA_API_KEY',
    requiresKey: false,
    jsonMode: false,
  },
  custom: {
    label: '自定义（OpenAI 兼容）',
    baseUrl: '',
    model: '',
    apiKeyEnv: 'RMEM_LLM_API_KEY',
    requiresKey: true,
    jsonMode: true,
  },
};

function firstDefined(...values) {
  return values.find((value) => value != null && value !== '');
}

function normalizeBaseUrl(baseUrl) {
  return String(baseUrl ?? '').trim().replace(/\/+$/, '');
}

/**
 * 解析最终生效的 LLM 配置。密钥优先级：
 * config.llm.apiKey > config.llm.apiKeyEnv 指向的环境变量 > 供应商默认环境变量 > RMEM_LLM_API_KEY
 */
export function resolveLlmConfig(cfg, env = process.env) {
  const llm = cfg?.llm ?? {};
  const preset = PROVIDER_PRESETS[llm.provider] ?? PROVIDER_PRESETS.custom;
  const apiKeyEnv = firstDefined(llm.apiKeyEnv, preset.apiKeyEnv, 'RMEM_LLM_API_KEY');
  const apiKey = firstDefined(
    llm.apiKey,
    apiKeyEnv ? env?.[apiKeyEnv] : null,
    env?.RMEM_LLM_API_KEY,
  );
  const baseUrl = normalizeBaseUrl(firstDefined(llm.baseUrl, preset.baseUrl));
  const model = firstDefined(llm.model, preset.model);
  const requiresKey = preset.requiresKey !== false;
  const missing = [];
  if (!baseUrl) missing.push('baseUrl');
  if (!model) missing.push('model');
  if (requiresKey && !apiKey) missing.push(`apiKey(${apiKeyEnv})`);

  return {
    enabled: llm.enabled !== false,
    provider: llm.provider ?? 'custom',
    label: preset.label ?? llm.provider ?? 'custom',
    baseUrl,
    model,
    apiKey: apiKey ?? null,
    apiKeyEnv,
    requiresKey,
    jsonMode: llm.jsonMode ?? preset.jsonMode ?? true,
    timeoutMs: Number(llm.timeoutMs ?? 30_000),
    maxRetries: Number(llm.maxRetries ?? 1),
    temperature: Number(llm.temperature ?? 0.6),
    maxTokens: Number(llm.maxTokens ?? 400),
    extract: {
      enabled: (llm.extract?.enabled ?? true) !== false,
      temperature: Number(llm.extract?.temperature ?? 0.1),
      maxTokens: Number(llm.extract?.maxTokens ?? 400),
    },
    reply: {
      enabled: (llm.reply?.enabled ?? true) !== false,
      temperature: Number(llm.reply?.temperature ?? 0.7),
      maxTokens: Number(llm.reply?.maxTokens ?? 300),
    },
    ready: llm.enabled !== false && missing.length === 0,
    missing,
  };
}

/** 从模型输出中尽力提取 JSON（容忍 ```json 围栏与前后解释文字）。 */
export function parseJsonLoose(text) {
  const raw = String(text ?? '').trim();
  if (!raw) throw new LlmError('模型返回为空', { kind: 'parse' });

  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : raw;
  try {
    return JSON.parse(candidate);
  } catch {
    const start = candidate.indexOf('{');
    const end = candidate.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(candidate.slice(start, end + 1));
      } catch {
        // 落到下面统一报错
      }
    }
    throw new LlmError(`无法解析为 JSON：${candidate.slice(0, 200)}`, { kind: 'parse' });
  }
}

function endpointOf(baseUrl) {
  return /\/chat\/completions$/.test(baseUrl) ? baseUrl : `${baseUrl}/chat/completions`;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function shouldRetry(status, error) {
  if (error && error.name === 'AbortError') return true;
  if (error && error.kind === 'network') return true;
  if (!status) return true;
  return status === 408 || status === 409 || status === 429 || status >= 500;
}

/**
 * 创建 LLM 客户端。未启用或缺少必要条件时返回 null，由调用方回退到规则抽取。
 */
export function createLlmClient(cfg, { env = process.env, fetchImpl = globalThis.fetch } = {}) {
  const resolved = resolveLlmConfig(cfg, env);
  if (!resolved.enabled || !resolved.ready) return null;

  const client = {
    ...resolved,
    async chat({ system, messages, temperature, maxTokens, json = false } = {}) {
      const startedAt = Date.now();
      const url = endpointOf(resolved.baseUrl);
      const payload = {
        model: resolved.model,
        messages: [
          ...(system ? [{ role: 'system', content: String(system) }] : []),
          ...(messages ?? []).map((message) => ({
            role: message.role ?? 'user',
            content: String(message.content ?? ''),
          })),
        ],
        temperature: temperature ?? resolved.temperature,
        max_tokens: maxTokens ?? resolved.maxTokens,
        stream: false,
      };
      if (json && resolved.jsonMode) {
        payload.response_format = { type: 'json_object' };
      }

      let lastError = null;
      for (let attempt = 0; attempt <= resolved.maxRetries; attempt += 1) {
        if (attempt > 0) await sleep(400 * attempt);
        try {
          const response = await fetchImpl(url, {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              ...(resolved.apiKey ? { authorization: `Bearer ${resolved.apiKey}` } : {}),
            },
            body: JSON.stringify(payload),
            signal: AbortSignal.timeout(resolved.timeoutMs),
          });

          if (!response.ok) {
            const body = await response.text().catch(() => '');
            lastError = new LlmError(`LLM 返回 HTTP ${response.status}`, {
              status: response.status,
              body: body.slice(0, 300),
              kind: 'http',
            });
            if (!shouldRetry(response.status, lastError)) throw lastError;
            continue;
          }

          const data = await response.json();
          const content = data?.choices?.[0]?.message?.content;
          if (typeof content !== 'string' || !content.trim()) {
            throw new LlmError('LLM 响应缺少 message.content', { kind: 'parse', body: data });
          }
          return {
            content,
            model: data.model ?? resolved.model,
            usage: data.usage ?? null,
            ms: Date.now() - startedAt,
          };
        } catch (error) {
          lastError = error instanceof LlmError
            ? error
            : new LlmError(`LLM 请求失败：${error.message}`, { kind: 'network' });
          if (!shouldRetry(lastError.status, lastError)) throw lastError;
        }
      }
      throw lastError ?? new LlmError('LLM 请求失败', { kind: 'network' });
    },

    async chatJson(options = {}) {
      const result = await client.chat({ ...options, json: true });
      return { ...result, json: parseJsonLoose(result.content) };
    },

    async ping() {
      const result = await client.chat({
        system: '你是连通性检查助手，只按用户要求回复。',
        messages: [{ role: 'user', content: '只回复两个字母：OK' }],
        temperature: 0,
        maxTokens: 8,
      });
      return { ok: true, model: result.model, ms: result.ms, content: result.content.trim() };
    },
  };

  return client;
}

export function describeLlm(resolved) {
  if (!resolved.enabled) return '未启用';
  if (!resolved.ready) {
    return `未就绪（缺少 ${resolved.missing.join('、')}）`;
  }
  return `${resolved.label} / ${resolved.model}`;
}
