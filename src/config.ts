/**
 * Environment and model selection.
 *
 * The agent needs two keys: one search key, and one model key. Any one of
 * three model providers works, so whoever runs this can use a key they
 * already have.
 */
import { anthropic } from '@ai-sdk/anthropic';
import { google } from '@ai-sdk/google';
import { openai } from '@ai-sdk/openai';
import type { LanguageModel } from 'ai';

// Load .env if there is one. Real environment variables win.
try {
  process.loadEnvFile();
} catch {
  // No .env file: rely on the environment.
}

type ProviderName = 'google' | 'openai' | 'anthropic';

// Fast, tool-calling models: speed matters more here than raw depth, because
// the facts come from search, not from the model's own knowledge.
const PROVIDERS: Record<ProviderName, { key: string; defaultModel: string; create: (id: string) => LanguageModel }> = {
  google: { key: 'GOOGLE_GENERATIVE_AI_API_KEY', defaultModel: 'gemini-3.8-flash', create: (id) => google(id) },
  openai: { key: 'OPENAI_API_KEY', defaultModel: 'gpt-6.1-terra', create: (id) => openai(id) },
  anthropic: { key: 'ANTHROPIC_API_KEY', defaultModel: 'claude-haiku-5-5', create: (id) => anthropic(id) },
};

export interface Config {
  model: LanguageModel;
  modelName: string; // "google:gemini-3.8-flash"
  tavilyKey: string;
  port: number;
  dbPath: string;
}

export class ConfigError extends Error {}

/**
 * MODEL=provider:model picks a model explicitly. Without it, the first
 * provider that has a key is used with its default model.
 */
function pickModel(env: NodeJS.ProcessEnv): { model: LanguageModel; modelName: string } {
  const names = Object.keys(PROVIDERS) as ProviderName[];
  const explicit = env.MODEL?.trim();

  if (explicit) {
    const [provider, ...rest] = explicit.split(':');
    const id = rest.join(':');
    if (!provider || !names.includes(provider as ProviderName) || !id) {
      throw new ConfigError(`MODEL must look like "provider:model", with provider one of ${names.join(', ')}. Got "${explicit}".`);
    }
    const p = PROVIDERS[provider as ProviderName];
    if (!env[p.key]) throw new ConfigError(`MODEL uses ${provider}, so ${p.key} must be set in .env.`);
    return { model: p.create(id), modelName: explicit };
  }

  const provider = names.find((n) => env[PROVIDERS[n].key]);
  if (!provider) {
    throw new ConfigError(`No model key found. Set one of these in .env: ${names.map((n) => PROVIDERS[n].key).join(', ')}.`);
  }
  const p = PROVIDERS[provider];
  return { model: p.create(p.defaultModel), modelName: `${provider}:${p.defaultModel}` };
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const tavilyKey = env.TAVILY_API_KEY?.trim();
  if (!tavilyKey) throw new ConfigError('TAVILY_API_KEY is not set. Web search needs it. Copy .env.example to .env and fill it in.');
  return {
    ...pickModel(env),
    tavilyKey,
    port: Number(env.PORT) || 3000,
    dbPath: env.DB_PATH?.trim() || 'data/memory.db',
  };
}

/**
 * The current time. AGENT_NOW (an ISO date-time) overrides it, so a reviewer
 * can have a conversation "last Monday" and then come back to today without
 * waiting a week. Unset in normal use.
 */
export function now(env: NodeJS.ProcessEnv = process.env): number {
  const fake = env.AGENT_NOW ? Date.parse(env.AGENT_NOW) : NaN;
  return Number.isNaN(fake) ? Date.now() : fake;
}
