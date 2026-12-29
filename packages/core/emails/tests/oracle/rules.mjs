import { writeFileSync } from 'node:fs';
import { Lexer } from '../../../../emails/node_modules/marked/lib/marked.esm.js';

const block = [
  'code',
  'fences',
  'heading',
  'hr',
  'blockquote',
  'list',
  'html',
  'def',
  'table',
  'lheading',
  'paragraph',
];
const inline = [
  'anyPunctuation',
  'autolink',
  '_backpedal',
  'blockSkip',
  'br',
  'code',
  'delLDelim',
  'emStrongLDelim',
  'link',
  'nolink',
  'punctuation',
  'reflink',
  'reflinkSearch',
  'tag',
  'url',
];

const snakeCase = (name) =>
  name
    .replace(/^_/, '')
    .replaceAll(/(?<=[a-z])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])/g, '_')
    .toUpperCase();

const declare = (scope, grammar, names) =>
  names.map((name) => {
    const { source, flags } = grammar[name];
    const pattern = source.replaceAll('\t', String.raw`\t`);
    const flagList = flags.replace('g', '');
    const rule = pattern.startsWith('^') ? 'anchored' : 'rule';
    return `${rule}!(${scope}_${snakeCase(name)}, r##"${pattern}"##, "${flagList}");`;
  });

writeFileSync(
  new URL('../../src/markdown/rules.rs', import.meta.url),
  [
    'use std::sync::LazyLock;',
    '',
    'use regress::Regex;',
    '',
    'use super::anchored::Anchored;',
    '',
    'macro_rules! rule {',
    '    ($name:ident, $pattern:literal, $flags:literal) => {',
    '        pub static $name: LazyLock<Regex> =',
    '            LazyLock::new(|| Regex::with_flags($pattern, $flags).expect("marked grammar compiles"));',
    '    };',
    '}',
    '',
    'macro_rules! anchored {',
    '    ($name:ident, $pattern:literal, $flags:literal) => {',
    '        pub static $name: LazyLock<Anchored> = LazyLock::new(|| Anchored::new($pattern, $flags));',
    '    };',
    '}',
    '',
    ...declare('BLOCK', Lexer.rules.block.gfm, block),
    '',
    ...declare('INLINE', Lexer.rules.inline.breaks, inline),
    '',
  ].join('\n'),
);
