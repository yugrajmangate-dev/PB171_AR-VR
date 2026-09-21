import { z } from 'zod';
import type { WorkflowState } from './workflow';

export const ref = () => crypto.randomUUID();
const id = z.string().uuid();
const shortText = z.string().max(300);
export const actionTypes = ['CLICK', 'TYPE', 'FILL_SECRET', 'SELECT', 'SCROLL', 'KEY', 'WAIT', 'NAVIGATE', 'BACK', 'FORWARD', 'OPEN_TAB', 'OPEN_APP', 'SWITCH_TAB', 'SUBMIT', 'UPLOAD'] as const;
export const ActionSchema = z.object({
  id, observationId: id, type: z.enum(actionTypes), target: id.optional(),
  value: z.string().max(2000).optional(), secretRef: id.optional(),
  direction: z.enum(['up', 'down', 'left', 'right']).optional(),
  amount: z.number().int().min(0).max(2000).optional(),
  key: z.enum(['Enter', 'Tab', 'Escape', 'ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Home', 'End']).optional(),
  waitMs: z.number().int().min(100).max(3000).optional(),
  pageRef: id.optional(), url: z.string().url().refine(value => /^https:\/\//i.test(value), 'NAVIGATE URLs must use HTTPS.').optional(), tabRef: id.optional(),
  app: z.enum(['gmail', 'chatgpt', 'whatsapp']).optional(),
  purpose: shortText,
}).strict();
export type AgentAction = z.infer<typeof ActionSchema>;
export const ElementSchema = z.object({
  ref: id, frameRef: id, role: shortText, label: shortText,
  kind: shortText, bounds: z.tuple([z.number(), z.number(), z.number(), z.number()]),
  enabled: z.boolean(), filled: z.boolean(), required: z.boolean(), valid: z.boolean(), checked: z.boolean().nullable(),
  sensitive: z.boolean(), secretKind: shortText.optional(), consequential: z.boolean(),
  options: z.array(z.object({ ref: id, label: shortText, selected: z.boolean() }).strict()).max(100),
  linkRef: id.optional(),
}).strict();
export type SafeElement = z.infer<typeof ElementSchema>;
export const PayloadSchema = z.object({
  protocolVersion: z.literal('1.0'), requestId: id, taskId: id, observationId: id,
  goal: z.string().max(4000), completionRule: z.enum(['goal', 'prepare', 'submit', 'answer', 'custom']),
  expectedText: shortText, pageRef: id,
  elements: z.array(ElementSchema).max(200),
  text: z.array(z.object({ ref: id, text: z.string().max(2000) }).strict()).max(80),
  secrets: z.array(z.object({ ref: id, kind: shortText }).strict()).max(100),
  tabs: z.array(z.object({ ref: id, current: z.boolean() }).strict()).max(20),
  workflow: z.object({
    current: z.number().int().min(0).max(50),
    steps: z.array(z.object({ id: z.string().max(100), app: z.enum(['gmail', 'chatgpt', 'whatsapp', 'generic']), label: z.string().max(600), complete: z.boolean() }).strict()).max(20),
  }).optional(),
  scroll: z.object({ x: z.number(), y: z.number(), moreBelow: z.boolean() }).strict(),
  history: z.array(z.object({ type: z.enum(actionTypes), target: id.optional(), status: z.enum(['verified', 'changed', 'unchanged', 'uncertain', 'failed']), code: shortText }).strict()).max(30),
  findings: z.object({ masked: z.number().int().min(0), localNer: z.boolean(), localVision: z.boolean() }).strict(),
}).strict();
export type SanitizedPayload = z.infer<typeof PayloadSchema>;
export const DecisionSchema = z.object({
  protocolVersion: z.literal('1.0'), requestId: id, taskId: id, observationId: id,
  decision: z.enum(['ACTION', 'NEEDS_USER', 'DONE_PROPOSED']),
  action: ActionSchema.optional(), message: z.string().max(2000),
  evidenceRefs: z.array(id).max(20).default([]),
  workflowStepComplete: z.boolean().optional(),
  workflowNextApp: z.enum(['gmail', 'chatgpt', 'whatsapp']).optional(),
}).strict().superRefine((value, ctx) => {
  if ((value.decision === 'ACTION') !== Boolean(value.action)) ctx.addIssue({ code: 'custom', message: 'ACTION requires exactly one action.' });
  if (value.action && value.action.observationId !== value.observationId) ctx.addIssue({ code: 'custom', message: 'Stale observation.' });
});
export type PlannerDecision = z.infer<typeof DecisionSchema>;

export interface LocalElement extends SafeElement {
  localId: number; frameId: number; origin: string; rawValue: string; optionValues: Record<string, string>; linkUrl?: string;
}
export interface Observation {
  id: string; tabId: number; url: string; pageRef: string; elements: LocalElement[];
  text: Array<{ ref: string; text: string }>; scroll: { x: number; y: number; moreBelow: boolean };
  blockedFrames: number; fingerprint: string; capturedAt: number; localVision: boolean;
  visualRegions: Array<{ x: number; y: number; width: number; height: number; category: string }>;
}
export type TaskStatus = 'idle' | 'running' | 'paused' | 'needs_user' | 'needs_approval' | 'completed' | 'failed' | 'stopped';
export interface ActionJournal {
  action: AgentAction; before: string; phase: 'intent' | 'observed'; consequential: boolean;
  confirmationAbsentBefore?: boolean;
  result?: 'verified' | 'changed' | 'unchanged' | 'uncertain' | 'failed'; code?: string;
}
export interface TaskRecord {
  id: string; goal: string; tabId: number; tabRef: string; tabs: Record<string, number>;
  origins: string[]; consent: 'confirm' | 'task'; status: TaskStatus;
  /** Explicit ordinary-site destination named by the user, if any. */
  requestedOrigin?: string;
  completionRule: 'goal' | 'prepare' | 'submit' | 'answer' | 'custom'; expectedText: string;
  step: number; maxSteps: number; startedAt: number; updatedAt: number; deadline: number;
  message: string; answer: string; checklist: Array<{ label: string; complete: boolean }>;
  journal: ActionJournal[]; pending?: AgentAction; pendingOrigin?: string; approval?: { action: AgentAction; fingerprint: string };
  completedEvidence: string[]; lastPayload?: SanitizedPayload;
  workflow?: WorkflowState;
  events: Array<{ time: number; kind: string; detail: string; durationMs?: number }>;
  metrics: { masked: number; requests: number; failedRequests: number; plannerMs: number; observationMs: number; failedActions: number };
}
export interface Settings { serverUrl: string; localNer: boolean; visualMode: 'auto' | 'always' | 'off'; enhancedVision: boolean; fastPaths: boolean; maxSteps: number; maxMinutes: number }
export const DEFAULT_SETTINGS: Settings = { serverUrl: 'http://127.0.0.1:8000', localNer: true, visualMode: 'auto', enhancedVision: false, fastPaths: false, maxSteps: 100, maxMinutes: 30 };
