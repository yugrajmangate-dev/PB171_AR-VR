import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { extract } from '../../src/lib/dom';

describe('Google Forms accessibility adapter', () => {
  const originalRect = HTMLElement.prototype.getBoundingClientRect;

  beforeEach(() => {
    HTMLElement.prototype.getBoundingClientRect = () => ({
      x: 10, y: 10, top: 10, left: 10, right: 210, bottom: 40,
      width: 200, height: 30, toJSON: () => ({}),
    }) as DOMRect;
    document.body.innerHTML = `
      <div id="question-title">Email address</div>
      <div role="textbox" contenteditable="true" aria-label="Your answer" aria-labelledby="question-title" aria-required="true"></div>
    `;
  });

  afterEach(() => {
    HTMLElement.prototype.getBoundingClientRect = originalRect;
    document.body.innerHTML = '';
  });

  it('uses the question title instead of the generic Your answer prompt', () => {
    const field = extract().find(item => item.role === 'textbox');
    expect(field).toMatchObject({ tag: 'div', role: 'textbox', label: 'Email address' });
  });
});
