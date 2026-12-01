export interface EditorState {
  value: string;
  start: number;
  end: number;
}

export type EditorAction =
  | 'bold'
  | 'italic'
  | 'strike'
  | 'code'
  | 'heading2'
  | 'heading3'
  | 'quote'
  | 'bullets'
  | 'numbers'
  | 'link'
  | 'button'
  | 'image'
  | 'codeBlock'
  | 'rule';

const wrap = ({ value, start, end }: EditorState, marker: string, placeholder: string): EditorState => {
  const selected = value.slice(start, end) || placeholder;
  const before = value.slice(0, start);
  const after = value.slice(end);
  if (before.endsWith(marker) && after.startsWith(marker)) {
    return {
      value: before.slice(0, -marker.length) + selected + after.slice(marker.length),
      start: start - marker.length,
      end: start - marker.length + selected.length,
    };
  }
  return {
    value: `${before}${marker}${selected}${marker}${after}`,
    start: start + marker.length,
    end: start + marker.length + selected.length,
  };
};

const prefixLines = ({ value, start, end }: EditorState, prefix: (index: number) => string): EditorState => {
  const lineStart = start === 0 ? 0 : value.lastIndexOf('\n', start - 1) + 1;
  const lastSelected = end > start && value[end - 1] === '\n' ? end - 1 : end;
  const nextBreak = value.indexOf('\n', lastSelected);
  const lineEnd = nextBreak === -1 ? value.length : nextBreak;
  const lines = value.slice(lineStart, lineEnd).split('\n');
  const allPrefixed = lines.every((line, index) => line.startsWith(prefix(index)));
  const replaced = lines
    .map((line, index) => (allPrefixed ? line.slice(prefix(index).length) : prefix(index) + line))
    .join('\n');
  return {
    value: value.slice(0, lineStart) + replaced + value.slice(lineEnd),
    start: lineStart,
    end: lineStart + replaced.length,
  };
};

const replaceSelection = (
  { value, start, end }: EditorState,
  text: string,
  selectFrom: number,
  selectTo: number,
): EditorState => ({
  value: value.slice(0, start) + text + value.slice(end),
  start: start + selectFrom,
  end: start + selectTo,
});

const blockPadding = (value: string, start: number, end: number) => ({
  before: start === 0 || value.slice(0, start).endsWith('\n\n') ? '' : value[start - 1] === '\n' ? '\n' : '\n\n',
  after: end === value.length || value.slice(end).startsWith('\n\n') ? '' : value[end] === '\n' ? '\n' : '\n\n',
});

const link = (state: EditorState, title: string, placeholder: string): EditorState => {
  const text = state.value.slice(state.start, state.end) || placeholder;
  const url = 'https://';
  const suffix = title ? ` "${title}"` : '';
  const markdown = `[${text}](${url}${suffix})`;
  const urlStart = text.length + 3;
  return replaceSelection(state, markdown, urlStart, urlStart + url.length);
};

export const applyAction = (state: EditorState, action: EditorAction): EditorState => {
  switch (action) {
    case 'bold': {
      return wrap(state, '**', 'bold text');
    }
    case 'italic': {
      return wrap(state, '_', 'italic text');
    }
    case 'strike': {
      return wrap(state, '~~', 'struck text');
    }
    case 'code': {
      return wrap(state, '`', 'code');
    }
    case 'heading2': {
      return prefixLines(state, () => '## ');
    }
    case 'heading3': {
      return prefixLines(state, () => '### ');
    }
    case 'quote': {
      return prefixLines(state, () => '> ');
    }
    case 'bullets': {
      return prefixLines(state, () => '- ');
    }
    case 'numbers': {
      return prefixLines(state, (index) => `${index + 1}. `);
    }
    case 'link': {
      return link(state, '', 'link text');
    }
    case 'button': {
      return link(state, 'button', 'Button label');
    }
    case 'image': {
      const alt = state.value.slice(state.start, state.end) || 'description';
      const url = 'https://';
      return replaceSelection(state, `![${alt}](${url})`, alt.length + 4, alt.length + 4 + url.length);
    }
    case 'codeBlock': {
      const { before, after } = blockPadding(state.value, state.start, state.end);
      const code = state.value.slice(state.start, state.end) || 'code';
      const open = `${before}\`\`\`\n`;
      return replaceSelection(state, `${open}${code}\n\`\`\`${after}`, open.length, open.length + code.length);
    }
    case 'rule': {
      const { before, after } = blockPadding(state.value, state.start, state.end);
      const text = `${before}---${after || '\n\n'}`;
      return replaceSelection(state, text, text.length, text.length);
    }
  }
};

export const insertText = (state: EditorState, text: string): EditorState =>
  replaceSelection(state, text, text.length, text.length);

export const shortcutAction = (event: KeyboardEvent): EditorAction | undefined => {
  if (!(event.metaKey || event.ctrlKey) || event.altKey) {
    return undefined;
  }
  const key = event.key.toLowerCase();
  if (event.shiftKey) {
    return key === 'x' ? 'strike' : undefined;
  }
  return ({ b: 'bold', i: 'italic', k: 'link', e: 'code' } as const)[key as 'b' | 'i' | 'k' | 'e'];
};
