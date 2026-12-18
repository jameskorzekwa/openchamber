import { toPublicAttachment } from './attachments.js';
import { publicQueuedCompactFields } from './queued-compact.js';
import type { QueuedItem, PublicQueuedItem } from './runtime.js';
import { z } from 'zod';
import { isRecord, isString } from '../shared/object-guards.js';

const text = z.unknown().transform((value) => isString(value) ? value.trim() : '').parse;
const fields = z.unknown().transform((value) => isRecord(value) ? value : null).parse;

export const toPublicItem = (item: QueuedItem): PublicQueuedItem => {
  const publicItem: Omit<PublicQueuedItem, 'attachments' | 'sendConfig'> & Partial<Pick<PublicQueuedItem, 'attachments' | 'sendConfig'>> = { id: item.id, createdAt: item.createdAt, content: item.content, text: item.text, ...publicQueuedCompactFields(item) };
  if (item.clientKey) publicItem.clientKey = item.clientKey;
  if (item.agentMention) publicItem.agentMention = item.agentMention;
  if (item.skills) publicItem.skills = [...item.skills];
  publicItem.attachments = item.attachments.map(toPublicAttachment);
  const contextPreview = item.contextPreview || item.context
    .filter((part) => part.kind !== 'instruction')
    .map((part) => text(fields(part.metadata?.openchamberContext)?.text) || part.text.trim())
    .find(Boolean);
  if (contextPreview) {
    const [firstLine = ''] = contextPreview.split('\n', 1);
    publicItem.contextPreview = firstLine.slice(0, 100)
      + (contextPreview.length > firstLine.length || firstLine.length > 100 ? '...' : '');
  }
  publicItem.sendConfig = { ...item.sendConfig };
  if (item.goal) publicItem.goal = { ...item.goal };
  if (item.scheduledTask) publicItem.scheduledTask = { projectId: item.scheduledTask.projectId, taskId: item.scheduledTask.taskId };
  return Object.assign(publicItem, { attachments: publicItem.attachments, sendConfig: publicItem.sendConfig });
};
