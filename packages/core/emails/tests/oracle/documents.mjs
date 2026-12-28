const words = [
  'backup',
  'FUTO',
  'naïve',
  'straße',
  'ŉord',
  'ﬁle',
  '日本語',
  'Привет',
  'İstanbul',
  '👋',
  '👩‍👩‍👧',
  '🇪🇺',
  '𝒳',
  'e\u0301',
  'a\u00a0b',
  'z\u200bw',
  'undefined',
  '—',
  '“quoted”',
  '€5',
  "it's",
  '&amp;',
  '&copy;',
  '&#39;',
  '&#x1F600;',
  '&bogus;',
  '&',
  '<',
  '>',
  '"',
  "'",
  '5*3*2',
  'snake_case_word',
  '1.',
  '#hash',
  'a|b',
  'C:\\dir',
  '\\*',
  '\\[',
  '\\\\',
  '\\|',
  '\\_',
  '\\<',
  '\\!',
  '\\—',
  '\\👋',
  'x'.repeat(30),
  'w'.repeat(95),
  `${'v'.repeat(40)}undefined${'u'.repeat(60)}`,
];
const urls = [
  'https://example.com',
  'https://example.com/a?b=1&c=2',
  'http://e.com/(x)',
  'HTTPS://UP.COM/Path_(y)',
  'mailto:a@b.co',
  'javascript:alert(1)',
  '/relative',
  '#anchor',
  'https://e.com/ü?q=é',
  'tel:123',
  'data:text/html,x',
  'https://e.com/a\\)b',
  'https://e.com/a*b*c',
  '{{inviteUrl}}',
  '{{inviteUrl|https://fallback.example/x}}',
  'https://e.com/?name={{name}}&code={{inviteCode|none}}',
  ' {{inviteUrl}} ',
  `https://e.com/${'p'.repeat(90)}`,
  '',
];
const variables = [
  '{{name}}',
  '{{ name | friend }}',
  '{{email}}',
  '{{inviteCode}}',
  '{{inviteUrl}}',
  '{{name|}}',
  '{{unknown}}',
  '{{name|a|b}}',
  '{{ email|*x* }}',
  '{{name',
  '{{name|{{inviteCode}}',
];
const names = ['', 'Ada', '<b>Bob</b> & "Co"', "O'Neil 👋", 'ﬁ ß', '{{email}}', '$& $1', 'ns 100% /?#'];
const noise = [
  ...'**__~~``[[]]()()<>!!\\\\||--==++##..::::&;"\'  \n\n\n\t\taAzZ019{}=/@',
  '👋',
  'é',
  '—',
  '¡',
  '\u00a0',
  '\u2028',
  '> ',
  '- ',
  '1. ',
  '    ',
  '\n\n',
  '```',
  '~~~',
  '***',
  '[ref]',
  '](',
  '<a ',
  '</a>',
  '<!--',
  '-->',
  '<code>',
  'www.a.co',
  'https://b.co/',
  'x@y.zz',
  '[x] ',
  '|-|-|\n',
  '\r',
  '\u0000',
  '\u000c',
];

const tags =
  'b i p div li ul ol h1 h4 table tr td tbody a span form button select option textarea title br hr img input blockquote pre font nobr body html head frameset template script style dd dt center caption em code u wbr ruby rt'.split(
    ' ',
  );

const repeat = (random, limit, produce) => Array.from({ length: 1 + random.integer(limit) }, produce);

const inline = (random, depth = 0) => {
  const nested = () => (depth < 3 ? inline(random, depth + 1) : random.pick(words));
  const parts = repeat(random, depth ? 3 : 7, () => {
    switch (random.integer(26)) {
      case 0:
        return `**${nested()}**`;
      case 1:
        return `*${nested()}*`;
      case 2:
        return `_${nested()}_`;
      case 3:
        return `__${nested()}__`;
      case 4:
        return `~~${nested()}~~`;
      case 5:
        return `~${nested()}~`;
      case 6:
        return `\`${random.pick(words)} ${random.pick(words)}\``;
      case 7:
        return `\`\` ${random.pick(words)}\` \`\``;
      case 8:
        return `[${nested()}](${random.pick(urls)})`;
      case 9:
        return `[${nested()}](<${random.pick(urls)}> "${random.pick([...words, 'button'])}")`;
      case 10:
        return `[${nested()}](${random.pick(urls)} '${random.pick(words)}')`;
      case 11:
        return `![${nested()}](${random.pick(urls)}${random.pick(['', ' "title"', ' (paren)'])})`;
      case 12:
        return random.pick([
          '[ref]',
          '[Ref][]',
          '[text][ref]',
          '[a *b*][other one]',
          '![pic][ref]',
          '[missing][none]',
          '[[ref]]',
          '[x [ref] y][ref]',
        ]);
      case 13:
        return random.pick([
          '<https://auto.link/a_b_>',
          '<me@example.com>',
          '<https://broken link>',
          'https://bare.example/a_b_c?d=(e).',
          'www.example.com/x,',
          'someone@example.com',
          'ftp://f.example/x',
          'see:https://x.co!',
        ]);
      case 14:
        return random.pick([
          '<b>raw</b>',
          '<a href="https://raw.example">',
          '</a>',
          '<br/>',
          '<!-- note -->',
          '<img src=x onerror=alert(1)>',
          '<kbd>',
          '</kbd>',
          '<code>',
          '</code>',
          '<script>',
          '<?php x ?>',
          '<![CDATA[x]]>',
          '<div class="note">',
        ]);
      case 15:
        return random.pick(variables);
      case 16:
        return random.pick(['  \n', '\\\n', '\n', ' \n ']);
      case 17:
        return random.pick(['***', '**', '*', '_', '__', '~~', '`', '```', '[', ']', '(', ')', '![', '\\']);
      default:
        return random.pick(words);
    }
  });
  return parts.join(random.pick([' ', ' ', ' ', '', '\n']));
};

const indent = (text, first, rest) =>
  text
    .split('\n')
    .map((line, index) => (index ? rest : first) + line)
    .join('\n');

const table = (random) => {
  const columns = 1 + random.integer(4);
  const row = (count) =>
    `|${Array.from({ length: count }, () => ` ${inline(random, 2).replaceAll('\n', ' ')} `).join('|')}|`;
  const delimiter = Array.from({ length: columns }, () =>
    random.pick(['---', ':--', '--:', ':-:', '-', ' :---: ']),
  ).join('|');
  const lines = [row(columns), random.chance(0.8) ? `|${delimiter}|` : delimiter];
  return [...lines, ...repeat(random, 4, () => row(random.chance(0.8) ? columns : 1 + random.integer(5)))].join('\n');
};

const list = (random, depth) => {
  const marker = random.pick(['-', '*', '+', '1.', '3.', '7)', '0.']);
  const separator = random.pick(['\n', '\n', '\n\n']);
  return repeat(random, 4, () => {
    const task = random.chance(0.15) ? random.pick(['[x] ', '[ ] ', '[X] ', '[\t] ']) : '';
    const gap = random.pick([' ', ' ', '  ', '\t', '     ']);
    const body = depth < 4 && random.chance(0.45) ? blocks(random, depth + 1, 2) : inline(random, 1);
    const width = random.chance(0.85) ? marker.length + 1 : random.integer(6);
    return indent(`${task}${body}`, `${marker}${gap}`, random.chance(0.9) ? ' '.repeat(width) : '\t');
  }).join(separator);
};

const block = (random, depth) => {
  switch (random.integer(depth > 3 ? 4 : 17)) {
    case 0:
      return `${'#'.repeat(1 + random.integer(7))} ${inline(random, 1)}${random.pick(['', ' ##', '#'])}`;
    case 1:
      return `${inline(random, 1)}\n${random.pick(['===', '---', '-', '= ='])}`;
    case 2:
      return random.pick(['---', '***', '_ _ _', '* * *', '--']);
    case 3:
    case 4:
    case 5:
      return inline(random);
    case 6:
    case 7:
    case 8:
      return list(random, depth);
    case 9:
    case 10:
      return table(random);
    case 11:
      return indent(blocks(random, depth + 1, 3), '> ', random.pick(['> ', '>', '', '> ', '>> ']));
    case 12: {
      const fence = random.pick(['```', '~~~', '````', '  ```']);
      return `${fence}${random.pick(['', 'js', ' a`b'])}\n${inline(random, 1)}\n\n  ${random.pick(words)}\n${random.chance(0.9) ? fence : ''}`;
    }
    case 13:
      return indent(inline(random, 1), '    ', '    ');
    case 14:
      return random.pick([
        `<div class="note" onclick="x">\n${inline(random, 2)}\n</div>`,
        `<!-- ${random.pick(words)} -->`,
        `<pre>\n${random.pick(words)}\n\n</pre>`,
        `<table><tr><td>${random.pick(words)}</td></tr></table>`,
        '<hr>',
        '<custom-tag>\nx',
        `<p>${random.pick(words)}`,
        '</div>',
      ]);
    case 15:
      return random.pick([
        '[ref]: https://ref.example/a "Title"',
        '[REF]: <https://ref.example/b>',
        "[other one]:\n  https://other.example\n  'multi\nline'",
        '[ref]: {{inviteUrl}} "button"',
        '[bad]: ',
        '[ref]: /rel',
      ]);
    default:
      return inline(random, 1);
  }
};

const blocks = (random, depth, limit) =>
  repeat(random, limit, () => block(random, depth)).join(random.pick(['\n\n', '\n\n', '\n', '\n\n\n']));

// marked stops escaping text after a raw <code>, so tags it does not recognise reach the HTML parser.
export const unescaped = (random) =>
  random.pick(['<code> ', '<kbd>', '<pre x> a', 'x <script> ']) +
  repeat(random, 8, () => {
    const tag = random.pick(tags);
    return (
      random.pick(['', ' ', '\n']) +
      (random.chance(0.5)
        ? random.pick([
            ...words,
            '&notit; &AMP &#x80;&#0;&#38;lt;&NotEqualTilde;&fjlig; &ampx',
            '&lt;/title&gt;',
            '</ title',
            '</',
            '<!- a',
            '<![CDATA[ a',
            '<!-- a',
            '\n1. a\n2. b\n\n',
            '\n\n',
            '</code>',
            '**a**',
            '[l](https://e.co)',
            '\n- a\n- b\n\n',
          ])
        : random.pick([
            `<${tag} !`,
            `</${tag} !`,
            `<${tag} x='1' !`,
            `<${tag} style="a:b" !`,
            `<${tag} href="https://q.co" "`,
            `<${tag} !/`,
            `<${tag} onload=x "`,
            `<?${tag} `,
            `<!${tag} `,
            `<${tag}\u2028!`,
            `<${tag} href="&notit;&copysx&amp;#38;" !`,
            `<${tag} start="${random.pick(['3', 'x', '0', '27', '4999', '-2', ' 5 '])}" type="${random.pick(['a', 'A', 'i', 'I', '1'])}" !`,
          ]))
    );
  }).join('');

const dense = [
  ['*', '**', '***', '_', '__', '~', '~~', 'a', 'b', ' ', '.', 'é', '—', '👋', '\\', '\n', '!', '€'],
  ['*', '_', '[a](b)', '`x*`', '<b*>', 'a', ' ', '**', '\\*', '[ref]', '~~', '\n'],
  ['http', 'www.', '@', 'a', '.', 'b', '-', '_', ' ', '\n', '  \n', 'ftp://', '👋', 'x', '&', '!', '+'],
  ['{{', '}}', 'name', '|', ' ', '{', '}', 'inviteUrl', '\ufeff', 'a', 'email'],
];

const markdown = (random) => {
  const mode = random.integer(10);
  if (mode < 2) return repeat(random, 45, () => random.pick(noise)).join('');
  if (mode === 2) return [...blocks(random, 0, 6)].filter(() => !random.chance(0.03)).join('');
  if (mode === 3) return blocks(random, 0, 6).replaceAll('\n', '\r\n');
  if (mode === 4) return unescaped(random);
  if (mode === 5) {
    const pieces = random.pick(dense);
    return repeat(random, 40, () => random.pick(pieces)).join('');
  }
  return blocks(random, 0, 6);
};

export const randomDocument = (random) => {
  const input = {
    subject: random.chance(0.4) ? `${random.pick(words)} ${random.pick(variables)}` : inline(random, 2),
    markdown: markdown(random),
  };
  if (random.chance(0.3)) {
    input.preview = random.pick([
      inline(random, 1),
      'p'.repeat(140 + random.integer(15)) + random.pick(['👋', '{{name}}', 'x']),
      '',
    ]);
  }
  if (random.chance(0.3)) {
    input.marketing = random.chance(0.7) ? { postalAddress: random.pick(['FUTO, 1 <Road> St', '', '日本 & co']) } : {};
  }
  const recipient = { name: random.pick(names), email: random.pick(['a@b.co', "ada+o'x@example.com"]) };
  if (random.chance(0.6)) {
    recipient.inviteCode = random.pick(['ABCDE12345', '']);
    recipient.inviteUrl = random.pick(['https://backups.futo.cloud/i?x=1&y=2', '']);
  }
  if (random.chance(0.6)) {
    recipient.unsubscribeUrl = 'https://api.example/unsub?token=a.b&c=<d>';
  }
  return [input, recipient];
};

const lengths = [1, 2, 3, 5, 8, 13, 19, 20, 21, 37, 38, 39, 57, 58, 74, 75, 76, 77, 78, 79, 80, 81, 82, 159, 160, 161];
const letters = ['a', 'é', '日', '👋', 'ß', '\u200b', '\u00a0', '-', 'ŉ'];

const word = (random) => {
  const text = random.pick(letters).repeat(random.pick(lengths));
  return random.chance(0.05) ? `${text}undefined${text}` : text;
};

const sentence = (random) =>
  repeat(random, 14, () => {
    const text = word(random);
    const styled = random.pick([
      text,
      text,
      text,
      text,
      `**${text}**`,
      `*${text}*x`,
      `\`${text}\``,
      `[${text}](https://e.co/${word(random)})`,
      `![${text}](https://e.co)`,
      `<https://e.co/${word(random)}>`,
      `${text}  \n`,
    ]);
    return styled + random.pick([' ', ' ', ' ', '', '\n', '  ', '\t', '\u2003', '\u200b']);
  }).join('');

const wrapped = (random, depth) => {
  const nested = (first, rest) =>
    indent(
      repeat(random, 3, () => (depth < 5 ? wrapped(random, depth + 1) : sentence(random))).join('\n\n'),
      first,
      rest,
    );
  switch (random.integer(9)) {
    case 0:
      return nested('- ', '  ');
    case 1:
      return nested(random.pick(['1. ', '7. ']), '   ');
    case 2:
      return nested('100000. ', '        ');
    case 3:
      return nested('> ', '> ');
    case 4:
      return `${'#'.repeat(1 + random.integer(6))} ${sentence(random).replaceAll('\n', ' ')}`;
    case 5:
      return `| ${sentence(random).replaceAll('\n', ' ')} | ${word(random)} |\n|---|---|\n| ${word(random)} | ${sentence(random).replaceAll('\n', ' ')} |`;
    default:
      return sentence(random);
  }
};

export const randomWrapping = (random) => [
  { subject: 'Wrapping', markdown: repeat(random, 3, () => wrapped(random, 0)).join('\n\n') },
  { name: '', email: 'a@b.co' },
];
