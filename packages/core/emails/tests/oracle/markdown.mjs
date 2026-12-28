import { mkdirSync, writeFileSync } from 'node:fs';
import { campaigns } from './campaigns.mjs';
import { randomDocument, randomWrapping } from './documents.mjs';
import { compileMarkdownEmail, createRandom, digest, emails } from './oracle.mjs';

const [output = new URL('../fixtures/markdown.jsonl', import.meta.url), documents = 460, wrappings = 12, seed = 1] =
  process.argv.slice(2);

const outcome = async ([input, recipient]) => {
  try {
    const { subject, htmlBody, textBody } = (await compileMarkdownEmail(input))(recipient);
    return [subject.toWellFormed(), htmlBody.toWellFormed(), textBody.toWellFormed()];
  } catch (error) {
    return error.message;
  }
};

const random = createRandom(Number(seed));
const lines = [];
const add = async (campaign) => {
  const result = await outcome(campaign);
  const expected = typeof result === 'string' ? result : [result[0], digest(result[1]), digest(result[2])];
  lines.push(JSON.stringify([...campaign, expected, emails.usesInviteVariables(campaign[0])]));
};
for (const campaign of Object.values(campaigns)) {
  await add(campaign);
}
for (let index = 0; index < Number(documents); index++) {
  await add(randomDocument(random));
}
for (let index = 0; index < Number(wrappings); index++) {
  await add(randomWrapping(random));
}
writeFileSync(output, `${lines.join('\n')}\n`);

if (process.argv.length === 2) {
  const directory = new URL('../fixtures/campaigns/', import.meta.url);
  mkdirSync(directory, { recursive: true });
  for (const name of ['inline', 'listordered', 'table', 'quote', 'vars', 'marketing']) {
    const [subject, html, text] = await outcome(campaigns[name]);
    writeFileSync(new URL(`${name}.json`, directory), `${JSON.stringify([...campaigns[name], subject])}\n`);
    writeFileSync(new URL(`${name}.html`, directory), html);
    writeFileSync(new URL(`${name}.txt`, directory), text);
  }
}
