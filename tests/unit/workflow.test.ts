import { describe, expect, it } from 'vitest';
import { definitionForWorkflowStep, detectWorkflow, hasWorkflowEvidence, nextWorkflowStep, parseRequestedDestination } from '../../src/agent/workflow';

describe('cross-site workflow routing', () => {
  it('keeps explicitly named services in the order requested', () => {
    const route = detectWorkflow('Go to Gmail, email Rahul, then open ChatGPT and search the web, then message him on WhatsApp.', 'https://mail.google.com');
    expect(route?.steps.map(step => step.app)).toEqual(['gmail', 'chatgpt', 'whatsapp']);
    expect(route?.allowedOrigins).toEqual(['https://mail.google.com', 'https://chatgpt.com', 'https://web.whatsapp.com']);
  });

  it('does not create a cross-site route for a single service', () => {
    expect(detectWorkflow('Fill this form on Gmail', 'https://mail.google.com')).toBeUndefined();
  });

  it('recognizes an explicitly named Google destination without trusting model URLs', () => {
    expect(parseRequestedDestination('Go on google.com and search for cloud computing')?.origin).toBe('https://www.google.com');
    expect(parseRequestedDestination('Search Google for cloud computing')?.origin).toBe('https://www.google.com');
    expect(parseRequestedDestination('Open chatgpt.com and search for cloud computing')?.origin).toBe('https://chatgpt.com');
    expect(parseRequestedDestination('Open Google Docs')?.origin).toBe('https://docs.google.com');
    expect(parseRequestedDestination('Open Google Drive and search for games folder')?.origin).toBe('https://drive.google.com');
    expect(parseRequestedDestination('Open YouTube, play Believer, and like it')?.origin).toBe('https://www.youtube.com');
    expect(parseRequestedDestination('Open Instagram website')?.origin).toBe('https://www.instagram.com');
    expect(parseRequestedDestination('Hey, open Facebook')?.origin).toBe('https://www.facebook.com');
  });

  it('can route Google search into a later named service', () => {
    const route = detectWorkflow('Go on Google, search for cloud computing, then open ChatGPT.', 'https://www.youtube.com');
    expect(route?.steps.map(step => step.app)).toEqual(['generic', 'chatgpt']);
    const task: any = { workflow: route, journal: [{ result: 'changed', action: { type: 'TYPE' } }] };
    expect(hasWorkflowEvidence(task, { url: 'https://www.google.com/', text: [{ ref: 'home', text: 'All Images News' }] } as any, { type: 'TYPE' })).toBe(false);
    expect(hasWorkflowEvidence(task, { url: 'https://www.google.com/search?q=cloud', text: [{ ref: 'results', text: 'Search results' }] } as any, { type: 'KEY', key: 'Enter' })).toBe(true);
  });

  it('routes an explicitly requested Google Doc to Docs instead of Google Search', () => {
    const route = detectWorkflow('Open ChatGPT and ask about cloud computing, then paste the answer into a Google Doc.', 'https://www.youtube.com');
    expect(route?.steps.map(step => step.app)).toEqual(['chatgpt', 'generic']);
    expect(route && definitionForWorkflowStep(route.steps[1]!).origin).toBe('https://docs.google.com');
    expect(route?.allowedOrigins).toContain('https://docs.google.com');
  });

  it('advances only after a service emits evidence', () => {
    const task: any = { workflow: detectWorkflow('Send an email in Gmail, then search ChatGPT.', 'https://mail.google.com'), journal: [{ result: 'changed', action: { type: 'CLICK' } }] };
    const observation: any = { text: [{ ref: 'evidence', text: 'Message sent' }], fingerprint: 'after' };
    expect(hasWorkflowEvidence(task, observation, { type: 'CLICK' })).toBe(true);
    expect(nextWorkflowStep(task, ['evidence'])).toBe(true);
    expect(task.workflow.current).toBe(1);
    expect(task.workflow.steps[0].complete).toBe(true);
  });
});
