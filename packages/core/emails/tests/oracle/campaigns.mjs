const v = {
  name: 'Ada <Lovelace> & "Co"',
  email: "ada+o'x@example.com",
  inviteCode: 'ABCDE12345',
  inviteUrl: 'https://backups.futo.cloud/i?x=1&y=2',
  unsubscribeUrl: 'https://api.example/unsub?token=a.b',
};
const long = 'https://example.com/' + 'a'.repeat(90);
const undef = 'https://example.com/' + 'b'.repeat(30) + 'undefined' + 'c'.repeat(60);
const md = (markdown, o = {}) => [{ subject: 'Subject', markdown, ...o }, v];
export const campaigns = {
  headings: md('# One\n## Two\n### Three\n#### Four\n###### Six ß\n\nSetext\n===\n\nSetext2\n---\n'),
  inline: md(
    '**bold** *em* _em2_ ~~del~~ ~del1~ `code <b>` ***both*** __x__ a**b**c\\* &amp; &copy; &#39; "quotes" \'s',
  ),
  breaks: md('line one\nline two  \nline three\\\nline four\n\nnew para'),
  listtight: md('- a\n- b\n  - c\n  - d\n    - e\n- f'),
  listloose: md('- a\n\n- b\n\n  para\n\n- c'),
  listordered: md('3. three\n4. four\n   1. nested\n\n0. zero list?'),
  listparen: md('1) one\n2) two'),
  tasks: md('- [x] done\n- [ ] todo\n- [X] loose\n\n- [ ] loose2'),
  table: md('| a | b | c |\n|:--|:-:|--:|\n| 1 | **2** | 3 |\n| x \\| y | `z` |\n'),
  code: md('```js\nconst a = "<b>";\n\n  indented & long ' + 'w'.repeat(90) + '\n```\n\n    indented code\n    two\n'),
  quote: md(
    '> quoted text that goes on for long enough that it needs to be wrapped by the plain text converter eventually\n> second\n>\n> > nested\n\nafter',
  ),
  hr: md('a\n\n---\n\nb\n\n***'),
  images: md(
    '![alt <x>](https://e.com/a.png "Title")\n\n![no](javascript:alert(1))\n\n[![i](https://e.com/a.png)](https://e.com)',
  ),
  button: md('[Join now](https://e.com/?a=1&b=2 "button")\n\n[Titled](https://e.com "Some \\"T\\"")'),
  html: md(
    '<div onclick="x">hi</div>\n\ninline <b>bold</b> <script>alert(1)</script>\n\n<!-- c -->\n\n<a href="https://x.y">**k**</a>',
  ),
  autolinks: md(
    'https://example.com/x?a=1&b=2. www.example.com, <https://e.com/a b> <https://e.com/a> foo@bar.com <foo@bar.com> ftp://x.y/z HTTP://UP.COM',
  ),
  urls: md(
    '[a](javascript:alert(1)) [b](data:text/html,x) [c](/rel) [d](MAILTO:a@b.c) [e](https://e.com/ü?q=é"\'<>) [f](<https://e.com/a b>) [g](tel:123)',
  ),
  nestedlink: md('[outer https://inner.com text](https://outer.com) [a [b](https://b.com) c](https://a.com)'),
  reflink: md('[x][ref] [ref] [ref][]\n\n[ref]: https://ref.com "T"\n'),
  vars: md(
    '# Hi {{name|friend}}\n\nHello {{ name }}, {{email}} code {{inviteCode}} [go]({{inviteUrl}}) [q](https://e.com/?n={{name}}) [btn]({{inviteUrl}} "button") {{unknown}} {{name|a|b}} `{{name}}`',
    { subject: 'Hey {{name|you}}', preview: 'P {{name}}' },
  ),
  varsmissing: [
    {
      subject: 'Hey {{name|you}} {{inviteCode}}',
      markdown: '{{name| pal }} {{inviteCode}} [go]({{inviteUrl}}) [go2]({{inviteUrl|https://fb.com/x}}) {{inviteUrl}}',
    },
    { name: '', email: 'a@b.c' },
  ],
  varimg: md('![{{name}}]({{inviteUrl}}) <{{email}}> {{email}}'),
  marketing: md('Hello', { marketing: { postalAddress: 'FUTO, 1 <Road> St' } }),
  marketingnoaddr: md('Hello', { marketing: {} }),
  marketingemptyaddr: md('Hello', { marketing: { postalAddress: '' } }),
  longurl: md(`${long}\n\n${undef}\n\nword [t](${undef})`),
  wrapvar: md('{{name|x}} ' + 'word '.repeat(30)),
  heading80: md('# ' + 'heading word '.repeat(12)),
  empty: md(''),
  longpreview: md('x', { preview: 'p'.repeat(200) }),
  preview149: md('x', { preview: 'p'.repeat(149) }),
  emojipreview: md('emoji \u{1f600} test', { preview: 'p'.repeat(149) + '\u{1f600}' }),
  crlf: md('a\r\nb\r\n\r\nc\rd'),
  tabs: md('-\ta\n-\tb\n\n\tcode\ttab'),
  forgedtoken: md('{{name}} yv&#48;00000000000t0x yv00000\u00000000000t0x', {
    marketing: { postalAddress: '1 yv000000000000t0x St' },
  }),
  asciifolds: md('<divſ>\n\n*a*\n\n<ſcript>\n\n*b*\n\n<\u212abd>\n\n*c*\n\n<x ſ="1">\n\n*d*'),
  narrow: md(`${'> '.repeat(33)}${'a '.repeat(50)}`),
  handlers: md('<code> <img onerror="x" onload="y" alt="z" !'),
  byteordermark: [
    { subject: '{{name|\ufeffpal\ufeff\u0085}}', markdown: '# \ufeff a\ufeff\n\n{{name|\ufeffpal\ufeff}} b' },
    { name: '', email: 'a@b.c' },
  ],
  dollar: [
    { subject: '{{name}}', markdown: '{{name}} $& {{email}}' },
    { name: '$& $1 {{email}}', email: 'e@x.y' },
  ],
  nbsp: md('a\u00a0b\u200bc \u2003 d \u3000e'),
  control: md('nul \u0000 bell \u0007 vt \u000b ff \u000c del \u007f end'),
  listhr: md('1. a\n   ```\n   code\n   ```\n2. b\n   > q\n'),
  tablewrap: md('| ' + 'cell '.repeat(20) + '| b |\n|---|---|\n| ' + 'long '.repeat(20) + '| d |\n'),
  slash: md('\\*not em\\* \\[x\\] \\\\ \\a 5 \\< 6 \\& "x"'),
  openemphasis: md('*a _b ~c '.repeat(1500)),
  openlinks: md('[a]('.repeat(3000)),
  openvariables: md('{{name|'.repeat(2000)),
  entityinurl: md('[x](https://e.com/?a&amp;b=%20%zz) [y](https://e.com/%E0%A4%A)'),
};
