import { writeFileSync } from 'node:fs';
import { compileMarkdownEmail, digest } from './oracle.mjs';

const units = { '> ': [40, 600, 5000], '**a ': [40, 300], '- ': [40, 300, 3000], '[a ': [40, 300], '~~a _b ': [40, 150] };

const lines = [];
for (const [unit, counts] of Object.entries(units)) {
  for (const count of counts) {
    const closing = { '**a ': '**', '~~a _b ': '_~~', '[a ': '](https://e.co)' }[unit] ?? '';
    const markdown = `${unit.repeat(count)}x${closing.repeat(count)}`;
    let expected;
    try {
      const { htmlBody, textBody } = (await compileMarkdownEmail({ subject: 's', markdown }))({ name: '', email: '' });
      expected = [digest(htmlBody), digest(textBody)];
    } catch (error) {
      expected = error.message;
    }
    lines.push(JSON.stringify([unit, closing, count, expected]));
  }
}
writeFileSync(new URL('../fixtures/nesting.jsonl', import.meta.url), `${lines.join('\n')}\n`);
