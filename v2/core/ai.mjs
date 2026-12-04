/**
 * core/ai.mjs —— OpenAI 兼容的模型接入。零依赖，只用全局 fetch。
 *
 * 为什么不是「绑定某一家」：国内能用的兼容端点太多（DeepSeek / 通义 / 智谱 / Kimi /
 * 本地 Ollama / one-api 网关），全都说 /chat/completions。绑一家等于自断退路。
 *
 * 配置存在 data/ai.json，**不读环境变量以外的任何地方**，也不上传任何东西 ——
 * 只有你点「打分」时，这一条岗位的文本才会发到你自己配的那个地址。
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const PRESETS = {
  deepseek: { baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
  moonshot: { baseUrl: 'https://api.moonshot.cn/v1', model: 'moonshot-v1-8k' },
  zhipu: { baseUrl: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4-flash' },
  qwen: { baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus' },
  /**
   * 看图用的模型：识别招聘截图必须用它。
   *
   * 普通文本模型（deepseek-chat 等）收不到图片，接口会直接报错 ——
   * 所以我们不猜、不降级，而是把「换个模型」这条信息明确传回去。
   */
  'qwen-vl': { baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-vl-max', vision: true },
  openai: { baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
  ollama: { baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen2.5:7b' },
};

function configPath(dataDir) {
  return join(dataDir, 'ai.json');
}

export function loadAiConfig(dataDir) {
  // 环境变量优先，且不落盘：不想把 key 写进文件的人用这个。
  //   PowerShell:  $env:JOBDESK_AI_KEY='sk-xxx'
  //   bash:        export JOBDESK_AI_KEY=sk-xxx
  const fromEnv = process.env.JOBDESK_AI_KEY;
  const file = configPath(dataDir);
  const onDisk = existsSync(file) ? safeParse(file) : null;

  if (fromEnv) {
    if (!onDisk?.baseUrl || !onDisk?.model) {
      // 只有 key 没有地址/模型，视为「还没配置」——缺的一半必须有，不能猜
      return null;
    }
    return { ...onDisk, apiKey: fromEnv, fromEnv: true };
  }
  return onDisk;
}

function safeParse(file) {
  try {
    const value = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    if (!value?.baseUrl || !value?.model) return null;
    return value;
  } catch {
    return null;
  }
}

export function saveAiConfig(dataDir, config) {
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(configPath(dataDir), `${JSON.stringify(config, null, 2)}\n`, 'utf8');
  return config;
}

export class AiError extends Error {
  constructor(message, status) {
    super(message);
    this.name = 'AiError';
    this.status = status;
  }
}

/**
 * 发一次对话请求。
 *
 * @param {{ baseUrl: string, apiKey?: string, model: string, temperature?: number }} config
 * @param {Array<{ role: string, content: string }>} messages
 * @param {{ json?: boolean, timeoutMs?: number, fetchImpl?: Function }} opts
 * @returns {Promise<string>} 助手回复的纯文本
 */
export async function chat(config, messages, { json = false, timeoutMs = 60000, fetchImpl = globalThis.fetch } = {}) {
  if (!config?.baseUrl || !config?.model) throw new AiError('还没配置模型：先跑 `jobdesk ai --base <url> --key <key> --model <name>`', 0);

  const url = `${config.baseUrl.replace(/\/+$/, '')}/chat/completions`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetchImpl(url, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        ...(config.apiKey ? { Authorization: `Bearer ${config.apiKey}` } : {}),
      },
      body: JSON.stringify({
        model: config.model,
        messages,
        temperature: config.temperature ?? 0.2,
        ...(json ? { response_format: { type: 'json_object' } } : {}),
      }),
    });

    const text = await res.text();
    if (!res.ok) {
      throw new AiError(`模型返回 ${res.status}：${text.slice(0, 300)}`, res.status);
    }

    let body;
    try {
      body = JSON.parse(text);
    } catch {
      throw new AiError(`模型返回的不是 JSON：${text.slice(0, 200)}`, res.status);
    }

    const content = body?.choices?.[0]?.message?.content;
    if (typeof content !== 'string' || !content.trim()) {
      throw new AiError('模型返回了空内容（检查模型名是否可用）', res.status);
    }
    return content;
  } catch (error) {
    if (error?.name === 'AbortError') throw new AiError(`请求超时（${timeoutMs}ms）`, 0);
    throw error;
  } finally {
    clearTimeout(timer);
  }
}
