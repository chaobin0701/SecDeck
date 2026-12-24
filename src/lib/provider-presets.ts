import { LlmProviderConfig } from '../types/sentinelforge';

export interface ProviderPreset {
  id: string;
  name: string;
  group: 'domestic' | 'international' | 'local';
  protocol: LlmProviderConfig['protocol'];
  baseUrl: string;
  requiresKey: boolean;
  keyPlaceholder?: string;
  badge?: string;
}

export const PROVIDER_PRESETS: ProviderPreset[] = [
  // 国内主流
  {
    id: 'deepseek',
    name: 'DeepSeek',
    group: 'domestic',
    protocol: 'openai',
    baseUrl: 'https://api.deepseek.com/v1',
    requiresKey: true,
    keyPlaceholder: 'sk-...',
    badge: '国内',
  },
  {
    id: 'dashscope',
    name: '阿里云百炼（通义千问）',
    group: 'domestic',
    protocol: 'openai',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    requiresKey: true,
    keyPlaceholder: 'sk-...',
    badge: '国内',
  },
  {
    id: 'zhipu',
    name: '智谱 BigModel（GLM）',
    group: 'domestic',
    protocol: 'openai',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    requiresKey: true,
    keyPlaceholder: '输入智谱 API Key',
    badge: '国内',
  },
  {
    id: 'moonshot',
    name: '月之暗面 Kimi（Moonshot）',
    group: 'domestic',
    protocol: 'openai',
    baseUrl: 'https://api.moonshot.cn/v1',
    requiresKey: true,
    keyPlaceholder: 'sk-...',
    badge: '国内',
  },
  {
    id: 'ark',
    name: '火山方舟（豆包）',
    group: 'domestic',
    protocol: 'openai',
    baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    requiresKey: true,
    keyPlaceholder: '输入火山方舟 API Key',
    badge: '国内',
  },
  {
    id: 'minimax',
    name: 'MiniMax',
    group: 'domestic',
    protocol: 'openai',
    baseUrl: 'https://api.minimaxi.com/v1',
    requiresKey: true,
    keyPlaceholder: '输入 MiniMax API Key',
    badge: '国内',
  },
  {
    id: 'siliconflow',
    name: '硅基流动 SiliconFlow',
    group: 'domestic',
    protocol: 'openai',
    baseUrl: 'https://api.siliconflow.cn/v1',
    requiresKey: true,
    keyPlaceholder: 'sk-...',
    badge: '国内',
  },
  // 国际 / 聚合主流
  {
    id: 'openai',
    name: 'OpenAI',
    group: 'international',
    protocol: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    requiresKey: true,
    keyPlaceholder: 'sk-...',
    badge: '国际',
  },
  {
    id: 'anthropic',
    name: 'Anthropic Claude',
    group: 'international',
    protocol: 'anthropic',
    baseUrl: 'https://api.anthropic.com',
    requiresKey: true,
    keyPlaceholder: 'sk-ant-...',
    badge: '国际',
  },
  {
    id: 'gemini',
    name: 'Google Gemini',
    group: 'international',
    protocol: 'openai',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    requiresKey: true,
    keyPlaceholder: 'AIza...',
    badge: '国际',
  },
  {
    id: 'openrouter',
    name: 'OpenRouter',
    group: 'international',
    protocol: 'openai',
    baseUrl: 'https://openrouter.ai/api/v1',
    requiresKey: true,
    keyPlaceholder: 'sk-or-...',
    badge: '聚合',
  },
  {
    id: 'xai',
    name: 'xAI Grok',
    group: 'international',
    protocol: 'openai',
    baseUrl: 'https://api.x.ai/v1',
    requiresKey: true,
    keyPlaceholder: 'xai-...',
    badge: '国际',
  },
  // 本地 / 自定义
  {
    id: 'ollama',
    name: 'Ollama（本地部署）',
    group: 'local',
    protocol: 'openai',
    baseUrl: 'http://127.0.0.1:11434/v1',
    requiresKey: false,
    keyPlaceholder: '本地 Ollama 通常无需填写 Key',
    badge: '本地',
  },
  {
    id: 'custom',
    name: '自定义服务商',
    group: 'local',
    protocol: 'openai',
    baseUrl: '',
    requiresKey: true,
    keyPlaceholder: 'sk-...',
    badge: '自定义',
  },
];

export const CONTEXT_WINDOW_PRESETS = [128_000, 256_000, 512_000] as const;
