/**
 * A small, safe Markdown renderer for model output.
 *
 * Model output can contain text copied from web pages, so it is treated as
 * untrusted: everything is HTML-escaped first, and only the handful of
 * patterns below are turned back into tags. That makes script injection
 * impossible by construction, with no sanitiser library.
 *
 * Citations like [2] become links to source number 2.
 */

const escapeHtml = (s) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Only http(s) links are allowed; anything else (javascript:, data:) is dropped. */
const safeUrl = (url) => (/^https?:\/\//i.test(url) ? url : null);

/**
 * Inline formatting for one line of already-escaped text.
 * `sources` maps a citation number to { url, title }.
 */
function inline(text, sources) {
  const held = []; // finished HTML, kept out of the way of later patterns
  const hold = (html) => `\u0000${held.push(html) - 1}\u0000`;

  let out = text
    // `code`
    .replace(/`([^`]+)`/g, (_m, code) => hold(`<code>${code}</code>`))
    // [label](url)
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (m, label, url) => {
      const href = safeUrl(url);
      return href ? hold(`<a href="${href}" target="_blank" rel="noopener noreferrer">${label}</a>`) : m;
    })
    // [2] or [2, 5]: citations
    .replace(/\[(\d+(?:\s*,\s*\d+)*)\]/g, (m, list) => {
      const links = list.split(',').map((raw) => {
        const n = Number(raw.trim());
        const source = sources.get(n);
        if (!source || !safeUrl(source.url)) return null;
        return `<a class="cite" href="${escapeHtml(source.url)}" target="_blank" rel="noopener noreferrer" title="${escapeHtml(source.title)}">${n}</a>`;
      });
      // An unknown number is left as plain text rather than a dead link.
      return links.every(Boolean) ? hold(links.join('')) : m;
    })
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*\w])\*([^*\s][^*]*)\*(?!\w)/g, '$1<em>$2</em>');

  return out.replace(/\u0000(\d+)\u0000/g, (_m, i) => held[Number(i)]);
}

const isTableRow = (line) => /^\s*\|.*\|\s*$/.test(line);
const isTableDivider = (line) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(line);
const cells = (line) => line.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());

/**
 * Render Markdown to HTML.
 * @param {string} markdown
 * @param {Map<number, {url: string, title: string}>} [sources]
 */
export function renderMarkdown(markdown, sources = new Map()) {
  // NUL is used below as a private placeholder, so it must not occur in the input.
  const lines = escapeHtml(markdown.replaceAll('\u0000', '')).split('\n');
  const html = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // ``` code block
    if (/^\s*```/.test(line)) {
      const body = [];
      i += 1;
      while (i < lines.length && !/^\s*```/.test(lines[i])) body.push(lines[i++]);
      i += 1; // closing fence (may be missing while streaming)
      html.push(`<pre><code>${body.join('\n')}</code></pre>`);
      continue;
    }

    // | table |
    if (isTableRow(line) && i + 1 < lines.length && isTableDivider(lines[i + 1])) {
      const head = cells(line);
      i += 2;
      const rows = [];
      while (i < lines.length && isTableRow(lines[i])) rows.push(cells(lines[i++]));
      html.push(
        '<div class="table-wrap"><table><thead><tr>' +
          head.map((c) => `<th>${inline(c, sources)}</th>`).join('') +
          '</tr></thead><tbody>' +
          rows.map((r) => `<tr>${r.map((c) => `<td>${inline(c, sources)}</td>`).join('')}</tr>`).join('') +
          '</tbody></table></div>',
      );
      continue;
    }

    // # heading (kept small: this is a chat, not a document)
    const heading = /^\s*(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      const level = Math.min(heading[1].length + 2, 5);
      html.push(`<h${level}>${inline(heading[2], sources)}</h${level}>`);
      i += 1;
      continue;
    }

    // - bullets or 1. numbers
    const bullet = /^\s*[-*•]\s+(.*)$/;
    const numbered = /^\s*\d+[.)]\s+(.*)$/;
    if (bullet.test(line) || numbered.test(line)) {
      const pattern = bullet.test(line) ? bullet : numbered;
      const tag = pattern === bullet ? 'ul' : 'ol';
      const items = [];
      while (i < lines.length && pattern.test(lines[i])) {
        items.push(`<li>${inline(pattern.exec(lines[i])[1], sources)}</li>`);
        i += 1;
      }
      html.push(`<${tag}>${items.join('')}</${tag}>`);
      continue;
    }

    if (line.trim() === '') {
      i += 1;
      continue;
    }

    // paragraph: consecutive plain lines
    const para = [];
    while (
      i < lines.length &&
      lines[i].trim() !== '' &&
      !/^\s*```/.test(lines[i]) &&
      !/^\s*#{1,6}\s/.test(lines[i]) &&
      !bullet.test(lines[i]) &&
      !numbered.test(lines[i]) &&
      !(isTableRow(lines[i]) && i + 1 < lines.length && isTableDivider(lines[i + 1]))
    ) {
      para.push(inline(lines[i], sources));
      i += 1;
    }
    html.push(`<p>${para.join('<br>')}</p>`);
  }

  return html.join('\n');
}

/** The citation numbers used in a piece of text, in order of first use. */
export function citedNumbers(markdown) {
  const found = new Set();
  for (const m of markdown.matchAll(/\[(\d+(?:\s*,\s*\d+)*)\]/g)) {
    for (const raw of m[1].split(',')) found.add(Number(raw.trim()));
  }
  return [...found];
}
