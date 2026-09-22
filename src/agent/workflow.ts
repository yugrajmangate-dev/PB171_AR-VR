import type { AgentAction, Observation, TaskRecord } from './protocol';

export type WorkflowApp = 'gmail' | 'chatgpt' | 'whatsapp' | 'generic';

export interface WorkflowStep {
  id: string;
  app: WorkflowApp;
  label: string;
  objective: string;
  complete: boolean;
  evidence: string[];
}

export interface WorkflowState {
  enabled: boolean;
  current: number;
  steps: WorkflowStep[];
  appTabs: Partial<Record<WorkflowApp, string>>;
  allowedOrigins: string[];
}

export interface AppDefinition {
  app: WorkflowApp;
  origin: string;
  url: string;
  words: RegExp;
  completion: RegExp;
}

export const APP_DEFINITIONS: AppDefinition[] = [
  { app: 'gmail', origin: 'https://mail.google.com', url: 'https://mail.google.com/mail/u/0/', words: /\b(?:gmail|email|e-mail|mail)\b/i, completion: /(?:message|email)\s+sent|sent\s+to|conversation\s+started|mail\s+sent/i },
  { app: 'chatgpt', origin: 'https://chatgpt.com', url: 'https://chatgpt.com/', words: /\b(?:chat\s*gpt|chatgpt|openai)\b/i, completion: /(?:search results|sources|answer|new chat|conversation)/i },
  { app: 'whatsapp', origin: 'https://web.whatsapp.com', url: 'https://web.whatsapp.com/', words: /\b(?:whatsapp|whats\s*app|wa)\b/i, completion: /(?:sent|delivered|message info|type a message|online)/i },
  { app: 'generic', origin: 'https://www.google.com', url: 'https://www.google.com/', words: /\b(?:google(?:\.com)?|google search)\b/i, completion: /(?:search results|web results|all|images|news|videos)/i },
];

// Google Docs is represented as the existing `generic` workflow app so the
// wire protocol stays backwards-compatible. Its destination is selected only
// when the user explicitly names Google Docs in that workflow step.
const GOOGLE_DOCS_DEFINITION: AppDefinition = {
  app: 'generic', origin: 'https://docs.google.com', url: 'https://docs.google.com/document/u/0/',
  words: /\b(?:google\s*docs?|docs\.google\.com)\b/i,
  completion: /(?:document|editing|all changes saved|saved to drive)/i,
};

export function definitionForWorkflowStep(step: WorkflowStep): AppDefinition | undefined {
  if (step.app === 'generic' && GOOGLE_DOCS_DEFINITION.words.test(`${step.objective} ${step.label}`)) return GOOGLE_DOCS_DEFINITION;
  return appDefinition(step.app);
}

/**
 * A small, explicit registry for ordinary destination sites.  These entries
 * are intentionally fixed rather than accepting a URL invented by a model.
 * A user can name one of these sites in a goal (for example, "go on
 * google.com"), and the controller may move the current tab there without a
 * planner round trip.
 */
export interface RequestedDestination {
  origin: string;
  url: string;
  label: string;
  allowedOrigins?: string[];
}

export const REQUESTED_DESTINATIONS: RequestedDestination[] = [
  { origin: 'https://www.google.com', url: 'https://www.google.com/', label: 'Google', allowedOrigins: ['https://www.google.co.in'] },
  { origin: 'https://www.youtube.com', url: 'https://www.youtube.com/', label: 'YouTube' },
  { origin: 'https://chatgpt.com', url: 'https://chatgpt.com/', label: 'ChatGPT' },
  { origin: 'https://docs.google.com', url: 'https://docs.google.com/document/u/0/', label: 'Google Docs' },
  { origin: 'https://drive.google.com', url: 'https://drive.google.com/drive/my-drive', label: 'Google Drive' },
  { origin: 'https://www.instagram.com', url: 'https://www.instagram.com/', label: 'Instagram' },
  { origin: 'https://www.facebook.com', url: 'https://www.facebook.com/', label: 'Facebook' },
];

export function parseRequestedDestination(goal: string): RequestedDestination | undefined {
  const text = goal.trim();
  // Literal hostnames are the safest signal.  The movement verb check avoids
  // treating a sentence such as "search Google" as a request to leave the
  // current site.
  const movement = /\b(?:go|open|visit|navigate|move)\s+(?:to|on|into)?\s*/i;
  for (const destination of REQUESTED_DESTINATIONS) {
    const host = destination.origin.replace(/^https:\/\//, '').replace(/^www\./, '').replace(/\/$/, '');
    const hostname = new RegExp(`\\b(?:https?:\\/\\/)?(?:www\\.)?${host.replace('.', '\\.')}(?:\\b|\\/)`, 'i');
    if (hostname.test(text) && movement.test(text)) return destination;
  }
  // Natural phrasing often omits ".com".  A search command that explicitly
  // names Google is also a destination request when the current tab is on a
  // different site.
  if (/\b(?:go|open|visit|navigate|move)\s+(?:(?:to|on|into)\s+)?google\b(?!\s*(?:docs?|drive)\b)/i.test(text)) {
    return REQUESTED_DESTINATIONS.find(item => item.label === 'Google');
  }
  if (/\b(?:search|look\s+up|find)\s+(?:on\s+)?google(?:\.com)?\b/i.test(text)) {
    return REQUESTED_DESTINATIONS.find(item => item.label === 'Google');
  }
  if (/\b(?:go|open|visit|navigate|move)\s+(?:(?:to|on|into)\s+)?chat\s*gpt\b/i.test(text)) {
    return REQUESTED_DESTINATIONS.find(item => item.label === 'ChatGPT');
  }
  if (/\b(?:go|open|visit|navigate|move)\s+(?:(?:to|on|into)\s+)?google\s*docs?\b/i.test(text)) {
    return REQUESTED_DESTINATIONS.find(item => item.label === 'Google Docs');
  }
  if (/\b(?:go|open|visit|navigate|move)\s+(?:(?:to|on|into)\s+)?google\s*drive\b/i.test(text)) {
    return REQUESTED_DESTINATIONS.find(item => item.label === 'Google Drive');
  }
  if (/\b(?:go|open|visit|navigate|move)\s+(?:(?:to|on|into)\s+)?youtube\b/i.test(text)) {
    return REQUESTED_DESTINATIONS.find(item => item.label === 'YouTube');
  }
  if (/\b(?:go|open|visit|navigate|move)\s+(?:(?:to|on|into)\s+)?instagram\b/i.test(text)) {
    return REQUESTED_DESTINATIONS.find(item => item.label === 'Instagram');
  }
  if (/\b(?:go|open|visit|navigate|move)\s+(?:(?:to|on|into)\s+)?facebook\b/i.test(text)) {
    return REQUESTED_DESTINATIONS.find(item => item.label === 'Facebook');
  }
  return undefined;
}

export function appDefinition(app: WorkflowApp): AppDefinition | undefined {
  return APP_DEFINITIONS.find(item => item.app === app);
}

export function appForOrigin(origin: string): WorkflowApp | undefined {
  return APP_DEFINITIONS.find(item => origin === item.origin)?.app;
}

function sentenceAround(goal: string, index: number): string {
  const left = Math.max(goal.lastIndexOf('.', index), goal.lastIndexOf('\n', index), goal.lastIndexOf(';', index));
  const rightCandidates = [goal.indexOf('.', index), goal.indexOf('\n', index), goal.indexOf(';', index)].filter(n => n >= 0);
  const right = rightCandidates.length ? Math.min(...rightCandidates) : goal.length;
  return goal.slice(left + 1, right).trim().replace(/\s+/g, ' ').slice(0, 600);
}

/**
 * Builds a deterministic high-level route from an explicit user request.
 * The model still controls page actions, but it cannot silently reorder or
 * invent application destinations. Explicit app mentions are the only thing
 * that add a cross-site origin to a task.
 */
export function detectWorkflow(goal: string, startOrigin?: string): WorkflowState | undefined {
  const matches: Array<{ app: WorkflowApp; index: number; objective: string }> = [];
  for (const definition of APP_DEFINITIONS) {
    const match = definition.words.exec(goal);
    definition.words.lastIndex = 0;
    if (match && match.index !== undefined) matches.push({ app: definition.app, index: match.index, objective: sentenceAround(goal, match.index) || goal.slice(0, 600) });
  }
  matches.sort((a, b) => a.index - b.index);
  const seen = new Set<WorkflowApp>();
  const unique = matches.filter(item => { if (seen.has(item.app)) return false; seen.add(item.app); return true; });
  if (unique.length < 2) return undefined;
  const steps: WorkflowStep[] = unique.map((item, index) => ({
    id: `workflow-${index + 1}-${item.app}`,
    app: item.app,
    label: item.objective || `Complete the ${item.app} step`,
    objective: item.objective || goal.slice(0, 600),
    complete: false,
    evidence: [],
  }));
  const allowedOrigins = [...new Set([startOrigin, ...steps.map(definitionForWorkflowStep).map(definition => definition?.origin)].filter(Boolean) as string[])];
  return { enabled: true, current: 0, steps, appTabs: {}, allowedOrigins };
}

export function currentWorkflowStep(task: TaskRecord): WorkflowStep | undefined {
  const workflow = task.workflow;
  return workflow?.enabled ? workflow.steps[workflow.current] : undefined;
}

export function workflowOriginForStep(task: TaskRecord): string | undefined {
  const step = currentWorkflowStep(task);
  return step ? definitionForWorkflowStep(step)?.origin : undefined;
}

function textOf(observation: Observation): string {
  return observation.text.map(item => item.text).join(' ');
}

/** Evidence is deliberately conservative. A model may suggest completion, but
 * the browser only advances when the page changed and the current app shows a
 * service-specific confirmation signal (or an explicit verified action). */
export function hasWorkflowEvidence(task: TaskRecord, observation: Observation, action?: AgentAction): boolean {
  const step = currentWorkflowStep(task);
  if (!step) return false;
  const definition = definitionForWorkflowStep(step);
  if (!definition) return false;
  const text = textOf(observation);
  const actionLooksRelevant = Boolean(action && ['CLICK', 'KEY', 'SUBMIT', 'TYPE'].includes(action.type));
  const objective = `${step.objective} ${step.label}`;
  // A Google home page already contains words such as "All" and "Images".
  // For a generic search step, only a real /search result URL is completion
  // evidence; typing the query alone must never advance the route.
  const genericSearchComplete = definition.origin !== 'https://www.google.com' || !/google\.com/i.test(observation.url) || /\/search\b/i.test(observation.url);
  const signal = genericSearchComplete && definition.completion.test(text);
  const searchOrCompose = /search|look up|find|ask|message|email|send|write|reply|compose/i.test(objective);
  return signal && (actionLooksRelevant || task.journal.some(entry => ['verified', 'changed'].includes(entry.result || ''))) || Boolean(searchOrCompose && action && action.type === 'KEY' && action.key === 'Enter' && observation.fingerprint !== task.journal.at(-1)?.before);
}

export function nextWorkflowStep(task: TaskRecord, evidence: string[]): boolean {
  const workflow = task.workflow;
  if (!workflow?.enabled) return false;
  const step = workflow.steps[workflow.current];
  if (!step || workflow.current >= workflow.steps.length - 1) return false;
  step.complete = true;
  step.evidence = [...new Set([...step.evidence, ...evidence])].slice(-20);
  workflow.current += 1;
  return true;
}

export function workflowComplete(task: TaskRecord): boolean {
  const workflow = task.workflow;
  return Boolean(workflow?.enabled && workflow.steps.length > 0 && workflow.steps.every(step => step.complete));
}

export function markCurrentStepComplete(task: TaskRecord, evidence: string[]): void {
  const workflow = task.workflow;
  if (!workflow?.enabled) return;
  const step = workflow.steps[workflow.current];
  if (!step) return;
  step.complete = true;
  step.evidence = [...new Set([...step.evidence, ...evidence])].slice(-20);
}
