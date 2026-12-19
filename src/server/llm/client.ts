import type { ZodSchema } from 'zod';
import type { ModelTier, LlmMessage, LlmResponse } from './types.js';
import type { StageResult } from '../pipeline/types.js';
import type { PromptKey } from '../prompts/version.js';
import { versionTag } from '../prompts/version.js';
import { callAnthropic } from './providers/anthropic.js';
import { callGemini } from './providers/gemini.js';
import { callOpenAICompat } from './providers/openai-compat.js';
import { logLlmRequest } from '../db/llm-request-log.js';

type CompatProvider = 'openai' | 'grok' | 'kimi' | 'openrouter';

// Fallback tier per stage — used only when a stage has no LLM_<STAGE>_PROVIDER/_MODEL override.
const STAGE_TIER: Record<PromptKey, ModelTier> = {
  extract: 'vision',
  normalise: 'reasoning',
  analyse: 'reasoning',
  corroborate: 'small',
  plan: 'reasoning',
  goals: 'reasoning',
  goal_suggestions: 'reasoning',
  cycle: 'reasoning',
  schedule: 'reasoning',
  checkin: 'small',
  // None of the four chat stages ever call dispatch() below — they go through
  // chat-client.ts's callChatModel(), which has its own per-stage resolution
  // (LLM_<STAGE>_PROVIDER, falling back to LLM_CHAT_PROVIDER). These entries
  // exist only because STAGE_TIER must be exhaustive over PromptKey.
  chat_orchestrator: 'reasoning',
  chat_report_agent: 'reasoning',
  chat_planning_agent: 'reasoning',
  chat_profile_agent: 'reasoning',
  chat_generic_agent: 'reasoning',
};

const TIER_ENV: Record<ModelTier, string> = {
  vision: 'LLM_VISION_PROVIDER',
  reasoning: 'LLM_REASONING_PROVIDER',
  small: 'LLM_SMALL_PROVIDER',
};

const TIER_MODEL_ENV: Record<ModelTier, string> = {
  vision: 'LLM_MODEL_VISION',
  reasoning: 'LLM_MODEL_REASONING',
  small: 'LLM_MODEL_SMALL',
};

const DEFAULT_PROVIDER: Record<ModelTier, string> = {
  vision: 'gemini',
  reasoning: 'gemini',
  small: 'openai',
};

const DEFAULT_MODELS: Record<string, Record<ModelTier, string>> = {
  anthropic: { vision: 'claude-opus-5', reasoning: 'claude-opus-5', small: 'claude-haiku-4-5-20251001' },
  gemini:    { vision: 'gemini-3.5-flash-lite', reasoning: 'gemini-3.5-flash', small: 'gemini-3.5-flash-lite' },
  openai:    { vision: 'gpt-4o',          reasoning: 'gpt-4o',          small: 'gpt-4o-mini' },
  grok:      { vision: 'grok-2-vision-1212', reasoning: 'grok-3',       small: 'grok-3-mini' },
  kimi:      { vision: 'moonshot-v1-128k', reasoning: 'moonshot-v1-128k', small: 'moonshot-v1-8k' },
  // OpenRouter model ids are vendor-prefixed slugs (see openrouter.ai/models).
  openrouter: { vision: 'openai/gpt-4o', reasoning: 'openai/gpt-4o', small: 'openai/gpt-4o-mini' },
};

// A declared-but-blank env var (`LLM_MODEL_VISION=`) must fall through like an
// unset one — `??` alone treats "" as present and would resolve to an empty model/provider.
function env(key: string): string | undefined {
  return process.env[key] || undefined;
}

// A stage that replaces another inherits its per-stage settings until it has
// its own: goals and cycles took over plan's job (docs/specs/09-goals-and-cycles.md),
// so they run on whatever LLM_PLAN_* picks unless LLM_GOALS_* / LLM_CYCLE_* is set.
// Goal suggestions (docs/specs/10-goals-first.md) follow plan the same way.
const STAGE_FALLBACK: Partial<Record<PromptKey, PromptKey>> = { goals: 'plan', cycle: 'plan', goal_suggestions: 'plan' };

function stageEnv(stage: PromptKey, key: (s: string) => string): string | undefined {
  const fallback = STAGE_FALLBACK[stage];
  return env(key(stage.toUpperCase())) ?? (fallback ? env(key(fallback.toUpperCase())) : undefined);
}

/**
 * Resolution order per stage: LLM_<STAGE>_PROVIDER/_MODEL overrides the
 * shared tier default (LLM_<TIER>_PROVIDER/_MODEL), which overrides the
 * hardcoded per-provider default. This lets every prompt pick its own
 * model, while still allowing one env var to set a sane default across a tier.
 */
function resolveProvider(stage: PromptKey): string {
  const tier = STAGE_TIER[stage];
  return (
    stageEnv(stage, s => `LLM_${s}_PROVIDER`) ??
    env(TIER_ENV[tier]) ??
    DEFAULT_PROVIDER[tier]
  );
}

function resolveModel(stage: PromptKey, provider: string): string {
  const tier = STAGE_TIER[stage];
  return (
    stageEnv(stage, s => `LLM_MODEL_${s}`) ??
    env(TIER_MODEL_ENV[tier]) ??
    DEFAULT_MODELS[provider]?.[tier] ??
    'gpt-4o'
  );
}

// Per-stage only (e.g. LLM_THINKING_PLAN=high) — Gemini's thinkingConfig.thinkingLevel,
// or OpenRouter's reasoning.effort; left unset, the model's own default applies.
function resolveThinkingLevel(stage: PromptKey): string | undefined {
  return stageEnv(stage, s => `LLM_THINKING_${s}`);
}

async function dispatch(stage: PromptKey, msg: LlmMessage): Promise<LlmResponse> {
  const provider = resolveProvider(stage);
  const model = resolveModel(stage, provider);
  if (provider === 'anthropic') return callAnthropic(model, msg);
  if (provider === 'gemini') return callGemini(model, msg, resolveThinkingLevel(stage));
  return callOpenAICompat(provider as CompatProvider, model, msg, resolveThinkingLevel(stage));
}

export async function callModel<T>(
  stage: PromptKey,
  msg: LlmMessage,
  schema: ZodSchema<T>,
  familyId?: string,
  requestId?: string,
): Promise<StageResult<T>> {
  const started = Date.now();
  // Resolved here too (dispatch() resolves them again internally) purely so
  // the provider/model are known for logging even on the catch path below,
  // where dispatch() never got far enough to return them.
  const provider = resolveProvider(stage);
  const model = resolveModel(stage, provider);
  const requestText = JSON.stringify({ system: msg.system, user: msg.user });
  let response: LlmResponse;

  try {
    response = await dispatch(stage, msg);
  } catch (err: unknown) {
    const status = (err as { status?: number }).status ?? 500;
    await logLlmRequest({
      stage, provider, model, promptVersion: versionTag(stage), familyId, requestId,
      status: 'error', errorCode: 'PROVIDER_ERROR', latencyMs: Date.now() - started,
      requestText, responseText: err instanceof Error ? err.message : String(err),
    });
    return {
      ok: false,
      error: { code: 'PROVIDER_ERROR', status, retryable: status === 429 || status >= 500 },
    };
  }

  const meta = {
    promptVersion: versionTag(stage),
    modelDeployment: response.model,
    latencyMs: Date.now() - started,
    inputTokens: response.inputTokens,
    outputTokens: response.outputTokens,
  };

  let parsed: unknown;
  try {
    parsed = JSON.parse(response.content);
  } catch {
    await logLlmRequest({
      stage, provider, model: response.model, promptVersion: meta.promptVersion, familyId, requestId,
      status: 'error', errorCode: 'SCHEMA_INVALID', inputTokens: meta.inputTokens, outputTokens: meta.outputTokens,
      latencyMs: meta.latencyMs, requestText, responseText: response.content,
    });
    return { ok: false, error: { code: 'SCHEMA_INVALID', detail: 'Response was not valid JSON' }, meta };
  }

  const result = schema.safeParse(parsed);
  if (!result.success) {
    await logLlmRequest({
      stage, provider, model: response.model, promptVersion: meta.promptVersion, familyId, requestId,
      status: 'error', errorCode: 'SCHEMA_INVALID', inputTokens: meta.inputTokens, outputTokens: meta.outputTokens,
      latencyMs: meta.latencyMs, requestText, responseText: response.content,
    });
    return { ok: false, error: { code: 'SCHEMA_INVALID', detail: result.error.message }, meta };
  }

  await logLlmRequest({
    stage, provider, model: response.model, promptVersion: meta.promptVersion, familyId, requestId,
    status: 'ok', inputTokens: meta.inputTokens, outputTokens: meta.outputTokens, latencyMs: meta.latencyMs,
    requestText, responseText: response.content,
  });
  return { ok: true, value: result.data, meta };
}
