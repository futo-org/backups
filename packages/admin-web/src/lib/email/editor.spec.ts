import { describe, expect, it } from 'vitest';
import { applyAction, insertText, type EditorState } from './editor';

const state = (marked: string): EditorState => {
  const start = marked.indexOf('[');
  const end = marked.indexOf(']') - 1;
  return { value: marked.replace('[', '').replace(']', ''), start, end };
};

const show = ({ value, start, end }: EditorState) =>
  `${value.slice(0, start)}[${value.slice(start, end)}]${value.slice(end)}`;

describe('applyAction', () => {
  it('wraps the selection and keeps it selected', () => {
    expect(show(applyAction(state('say [hi] there'), 'bold'))).toBe('say **[hi]** there');
  });

  it('unwraps an already wrapped selection', () => {
    expect(show(applyAction(state('say **[hi]** there'), 'bold'))).toBe('say [hi] there');
  });

  it('inserts a placeholder when nothing is selected', () => {
    expect(show(applyAction(state('a []b'), 'italic'))).toBe('a _[italic text]_b');
  });

  it('prefixes every selected line and toggles it back', () => {
    const numbered = applyAction(state('[one\ntwo]'), 'numbers');
    expect(numbered.value).toBe('1. one\n2. two');
    expect(applyAction(numbered, 'numbers').value).toBe('one\ntwo');
  });

  it('prefixes the whole current line from a caret', () => {
    expect(applyAction(state('intro\nhead[]ing\nrest'), 'heading2').value).toBe('intro\n## heading\nrest');
  });

  it('leaves the next line alone when the selection ends just after a newline', () => {
    const value = 'one\ntwo';
    expect(applyAction({ value, start: 0, end: 4 }, 'heading2').value).toBe('## one\ntwo');
    expect(applyAction({ value: 'a\nb\nc', start: 0, end: 4 }, 'bullets').value).toBe('- a\n- b\nc');
  });

  it('prefixes an empty first line when the caret is at the very start', () => {
    expect(applyAction({ value: '\ntext', start: 0, end: 0 }, 'bullets').value).toBe('- \ntext');
  });

  it('builds a button link with the url selected', () => {
    expect(show(applyAction(state('[Open]'), 'button'))).toBe('[Open]([https://] "button")');
  });

  it('pads block elements onto their own paragraph', () => {
    expect(applyAction(state('text[]'), 'rule').value).toBe('text\n\n---\n\n');
  });
});

describe('insertText', () => {
  it('replaces the selection and moves the caret after the insert', () => {
    expect(show(insertText(state('Hi [x]!'), '{{name}}'))).toBe('Hi {{name}}[]!');
  });
});
