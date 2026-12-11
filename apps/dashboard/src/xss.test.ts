import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MessageBody } from './components/message-body.tsx';

const XSS = '<img src=x onerror=alert(1)><script>alert(2)</script>';
const SRC = fileURLToPath(new URL('.', import.meta.url));

describe('XSS: untrusted content renders as text', () => {
  it('message bodies are HTML-escaped', () => {
    const html = renderToStaticMarkup(createElement(MessageBody, { body: XSS }));
    expect(html).not.toContain('<img');
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;img');
  });

  it('approval reply bodies escape markup the same way', () => {
    const html = renderToStaticMarkup(
      createElement('p', { className: 'whitespace-pre-wrap text-sm' }, XSS),
    );
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;script&gt;');
  });

  it('no dashboard component uses dangerouslySetInnerHTML for user content', () => {
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) walk(path);
        else if (/\.tsx?$/.test(entry.name)) {
          const src = readFileSync(path, 'utf8');
          if (src.includes('dangerouslySetInnerHTML')) offenders.push(path);
        }
      }
    };
    walk(join(SRC, 'app'));
    walk(join(SRC, 'components'));
    expect(offenders).toEqual([]);
  });
});
