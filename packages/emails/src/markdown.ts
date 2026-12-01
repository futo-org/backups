import { Marked, type Tokens } from 'marked';

const escapeHtml = (value: string) =>
  value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');

export type UrlRewriter = (href: string) => string;

const headingClasses: Record<number, string> = {
  1: 'mt-8 mb-4 text-2xl font-semibold text-dark',
  2: 'mt-8 mb-3 text-xl font-semibold text-dark',
  3: 'mt-6 mb-2 text-lg font-semibold text-dark',
};

const createMarked = (rewriteUrl: UrlRewriter) => {
  const safeUrl = (href: string) => {
    const rewritten = rewriteUrl(href.trim());
    return /^(https?:|mailto:)/i.test(rewritten) ? escapeHtml(rewritten) : '#';
  };

  return new Marked({
    gfm: true,
    breaks: true,
    renderer: {
      html: ({ text }) => escapeHtml(text),
      heading({ tokens, depth }) {
        const level = Math.min(depth, 3);
        return `<h${level} class="${headingClasses[level]}">${this.parser.parseInline(tokens)}</h${level}>`;
      },
      paragraph({ tokens }) {
        return `<p class="my-4 text-base leading-6 text-dark">${this.parser.parseInline(tokens)}</p>`;
      },
      link({ href, title, tokens }) {
        const text = this.parser.parseInline(tokens);
        if (title === 'button') {
          return `<a href="${safeUrl(href)}" class="my-2 inline-block rounded-lg bg-primary px-6 py-3 text-base font-medium text-white no-underline">${text}</a>`;
        }
        const titleAttribute = title ? ` title="${escapeHtml(title)}"` : '';
        return `<a href="${safeUrl(href)}"${titleAttribute} class="text-primary underline">${text}</a>`;
      },
      image({ href, title, text }) {
        const titleAttribute = title ? ` title="${escapeHtml(title)}"` : '';
        return `<img src="${safeUrl(href)}" alt="${escapeHtml(text)}"${titleAttribute} class="my-4 max-w-full rounded-lg" />`;
      },
      strong({ tokens }) {
        return `<strong class="font-semibold">${this.parser.parseInline(tokens)}</strong>`;
      },
      em({ tokens }) {
        return `<em class="italic">${this.parser.parseInline(tokens)}</em>`;
      },
      del({ tokens }) {
        return `<del class="line-through">${this.parser.parseInline(tokens)}</del>`;
      },
      codespan({ text }) {
        return `<code class="rounded bg-neutral-100 px-1 font-mono text-sm">${escapeHtml(text)}</code>`;
      },
      code({ text }) {
        return `<pre class="my-4 overflow-x-auto rounded-lg bg-neutral-100 p-4 font-mono text-sm leading-5 text-dark"><code>${escapeHtml(text)}</code></pre>`;
      },
      blockquote({ tokens }) {
        return `<blockquote class="my-4 border-0 border-l-4 border-solid border-neutral-300 pl-4 text-subtle">${this.parser.parse(tokens)}</blockquote>`;
      },
      hr() {
        return '<hr class="my-6 border-0 border-t border-solid border-neutral-200" />';
      },
      list(token: Tokens.List) {
        const tag = token.ordered ? 'ol' : 'ul';
        const start = token.ordered && token.start !== 1 && token.start !== '' ? ` start="${token.start}"` : '';
        const items = token.items.map((item) => this.listitem(item)).join('');
        return `<${tag}${start} class="my-4 pl-6 text-base leading-6 text-dark">${items}</${tag}>`;
      },
      listitem(item: Tokens.ListItem) {
        return `<li class="my-1">${this.parser.parse(item.tokens)}</li>`;
      },
      checkbox({ checked }) {
        return checked ? '&#9745; ' : '&#9744; ';
      },
      table(token: Tokens.Table) {
        const cell = (tag: 'th' | 'td', value: Tokens.TableCell) => {
          const align = value.align ? ` align="${value.align}"` : '';
          const weight = tag === 'th' ? ' font-semibold' : '';
          return `<${tag}${align} class="border border-solid border-neutral-200 px-3 py-2 text-left text-sm${weight}">${this.parser.parseInline(value.tokens)}</${tag}>`;
        };
        const header = `<tr>${token.header.map((value) => cell('th', value)).join('')}</tr>`;
        const rows = token.rows.map((row) => `<tr>${row.map((value) => cell('td', value)).join('')}</tr>`).join('');
        return `<table class="my-4 w-full border-collapse"><thead>${header}</thead><tbody>${rows}</tbody></table>`;
      },
    },
  });
};

export const markdownToEmailHtml = (markdown: string, rewriteUrl: UrlRewriter = (href) => href): string =>
  createMarked(rewriteUrl).parse(markdown, { async: false });
