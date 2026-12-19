import type { JsonObject, JsonValue } from '../shared/json-values.js';
import { isRecord } from '../shared/object-guards.js';

export interface LoopInfo {
  id: string;
  sessionID: JsonValue | undefined;
  time: JsonObject;
}

export interface AssistantInfo extends LoopInfo {
  role: 'assistant';
  summary: boolean;
  agent?: JsonValue | undefined;
  providerID?: JsonValue | undefined;
  modelID?: JsonValue | undefined;
  variant?: JsonValue | undefined;
  finish: JsonValue | undefined;
  tokens: JsonValue | undefined;
  error?: { name: JsonValue | undefined } | undefined;
}

export interface LoopMessage {
  info: AssistantInfo | (LoopInfo & { role: 'user'; synthetic: boolean });
  parts: { type: 'text'; text: string }[];
}

const jsonFields = (value: JsonValue | undefined) => isRecord(value) ? value : undefined;
const isJsonArray = (value: JsonValue | undefined): value is JsonValue[] => Array.isArray(value);

const policyStop = (message: JsonObject) => {
  const error = jsonFields(message.error);
  return message.finish === 'content-filter'
    || /^(?:provider\.)?(?:content[-_]filter|cyber_policy)$/i.test(String(error?.type ?? ''))
    || /\b(?:cyber_policy|safeguards flagged this (?:message|session))\b/i.test(String(error?.message ?? ''));
};

export const toLoopMessage = (raw: JsonValue): LoopMessage | null => {
  const message = jsonFields(raw);
  const id = String(message?.id ?? '');
  if (!id || !message) return null;
  const time: JsonObject = { ...jsonFields(message.time) };
  const base = { id, sessionID: message.sessionID, time };
  if ((message.type === 'assistant' || (message.type === 'idle' && message.outcome === 'failed')) && policyStop(message)) {
    return {
      info: {
        ...base, role: 'assistant', summary: false, finish: 'content-filter',
        tokens: message.tokens, error: { name: 'provider.content-filter' },
      },
      parts: [],
    };
  }
  switch (message.type) {
    case 'user':
    case 'synthetic':
      return {
        info: { ...base, role: 'user', synthetic: message.type === 'synthetic' },
        parts: message.text ? [{ type: 'text', text: String(message.text) }] : [],
      };
    case 'assistant': {
      const model = jsonFields(message.model) ?? {};
      const error = message.error ? { name: jsonFields(message.error)?.type, ...jsonFields(message.error) } : undefined;
      return {
        info: {
          ...base,
          role: 'assistant',
          summary: false,
          agent: message.agent,
          providerID: model.providerID,
          modelID: model.id,
          variant: model.variant,
          finish: message.finish,
          tokens: message.tokens,
          error,
        },
        parts: (isJsonArray(message.content) ? message.content : [])
          .map(jsonFields)
          .filter((part): part is JsonObject => part?.type === 'text' && Boolean(part.text))
          .map((part) => ({ type: 'text', text: String(part.text) })),
      };
    }
    case 'compaction': {
      if (message.status !== 'completed') return null;
      return {
        info: {
          ...base,
          time: { ...time, completed: time.completed ?? time.created },
          role: 'assistant',
          summary: true,
          tokens: message.tokens,
          finish: 'stop',
        },
        parts: message.summary ? [{ type: 'text', text: String(message.summary) }] : [],
      };
    }
    default:
      return null;
  }
};
