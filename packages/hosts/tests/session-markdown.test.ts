import assert from 'node:assert/strict';
import { it } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MarkdownView } from '../../ui/components/MarkdownView.js';

const render = (text: string, variant: 'prompt' | 'reply' = 'prompt') =>
  renderToStaticMarkup(createElement(MarkdownView, {
    text, variant, onTaskClick() {}, onLinkClick() {},
  }));

for (const variant of ['prompt', 'reply'] as const) {
  it(`renders slash-separated emphasis in ${variant} messages`, () => {
    assert.ok(render('**通过**/**失败**', variant).includes('<strong>通过</strong>/<strong>失败</strong>'));
    assert.ok(render('**通过**/*失败*', variant).includes('<strong>通过</strong>/<em>失败</em>'));
  });

  it(`only links canonical positive task numbers in ${variant} messages`, () => {
    const html = render('`TASK-1` `TASK-74` `TASK-0` `TASK-01`', variant);
    assert.equal(html.match(/<button /g)?.length, 2);
    for (const id of ['TASK-1', 'TASK-74']) {
      assert.ok(html.includes(`<button type="button" class="ws-inline-task">${id}</button>`), html);
    }
    for (const id of ['TASK-0', 'TASK-01']) {
      assert.ok(html.includes(`<code class="ws-inline-code">${id}</code>`), html);
    }
  });
}

it('renders nested emphasis around code, task buttons and links without nested controls', () => {
  const html = render('前**粗体*斜体*和`code`** 后 ***组合*** **[去*看*`TASK-76`](https://example.org/a(b))** `TASK-76`');
  assert.match(html, /前<strong>粗体<em>斜体<\/em>和<code class="ws-inline-code">code<\/code><\/strong> 后/);
  assert.match(html, /<em><strong>组合<\/strong><\/em>/);
  assert.ok(html.includes('<strong><a href="https://example.org/a(b)" class="ws-link">去<em>看</em><code class="ws-inline-code">TASK-76</code></a></strong>'));
  assert.equal(html.match(/<button/g)?.length, 1);
  assert.doesNotMatch(html, /\*/);
});

it('preserves literal examples, escaped delimiters, unmatched tokens and large star runs', () => {
  const stars = '*'.repeat(10000);
  const html = render('`**literal**` \\*literal\\* ' + stars + ' **unclosed');
  assert.ok(html.includes('>**literal**</code> \\*literal\\* ' + stars + ' **unclosed'));
  assert.doesNotMatch(html, /<strong>|<em>/);
});

it('renders six heading levels and ordered and unordered sublists across blank lines', () => {
  const titles = Array.from({ length: 6 }, (_, i) => '#'.repeat(i + 1) + ' **标题**');
  const html = render([...titles, '3. 步骤', '   + 一', '     1. 甲', '   + 二', '', '1. 结束'].join('\r\n'));
  for (let i = 1; i <= 6; i++) {
    assert.ok(html.includes('<h' + i + ' class="ws-md-h ws-md-h' + i + '"><strong>标题</strong></h' + i + '>'));
  }
  assert.ok(html.includes('<ol start="3" class="ws-md-ol"><li><p class="ws-md-p">步骤</p><ul class="ws-md-ul ws-md-sub"><li>一' +
    '<ol start="1" class="ws-md-ol ws-md-sub"><li>甲</li></ol></li><li>二</li></ul></li><li><p class="ws-md-p">结束</p></li></ol>'));
});

it('retains handoff examples in prompts and only removes duplicates in replies', () => {
  const example = '```json\r{"whatWasImplemented":"示例"}\r```';
  assert.match(render(example), /<pre class="ws-pre"><code>.*whatWasImplemented/);
  assert.doesNotMatch(render(example, 'reply'), /whatWasImplemented/);
});

it('matches fence type and length and keeps unfinished blocks literal through EOF', () => {
  const html = render('~~~~js\n  **bold**\n\n~~~\n```\n~~~~ extra\n~~~~~\n*after*\n```\n`TASK-76` https://example.org <img>');
  assert.ok(html.includes('<code>  **bold**\n\n~~~\n```\n~~~~ extra</code></pre><p class="ws-md-p"><em>after</em></p>'));
  assert.ok(html.includes('<code>`TASK-76` https://example.org &lt;img&gt;</code>'));
  assert.doesNotMatch(html, /<a |<button|<img|<strong>/);
});

it('accepts only absolute HTTP(S) links, keeps punctuation outside and escapes HTML', () => {
  const invalid = ['javascript:alert(1)', 'data:text/html,<script>', '//x', '/x', 'https:///x',
    'http://', 'http://bad host', 'https://x\n.test', 'https://x\u0000', 'http://[', 'https://x\\y'];
  for (const url of invalid) assert.doesNotMatch(render('[go](' + url + ')'), /<a |<script>/, url);
  const html = render('<img onerror="x"> <script>alert(1)</script> <HTTPS://example.org/a(b)>。[**文档**](http://example.org)');
  assert.doesNotMatch(html, /<img|<script/);
  assert.ok(html.includes('href="HTTPS://example.org/a(b)" class="ws-link">HTTPS://example.org/a(b)</a>。'));
  assert.ok(html.includes('href="http://example.org" class="ws-link"><strong>文档</strong></a>'));
  const passive = renderToStaticMarkup(createElement(MarkdownView, { text: '[文档](https://example.org) `TASK-76`' }));
  assert.match(passive, /文档/);
  assert.doesNotMatch(passive, /<a |<button/);
});

it('keeps unmatched stars and malformed link targets local to their context', () => {
  const html = render('**共 2*3 次测试** *斜体**加粗**斜体* **检查 `src/**/*.ts` 文件**\n[示例](未闭合\n**下一步** `pnpm test`');
  assert.ok(html.includes('<strong>共 2*3 次测试</strong> <em>斜体<strong>加粗</strong>斜体</em>'));
  assert.ok(html.includes('<strong>检查 <code class="ws-inline-code">src/**/*.ts</code> 文件</strong>'));
  assert.ok(html.includes('[示例](未闭合<br/><strong>下一步</strong> <code class="ws-inline-code">pnpm test</code>'));
});

it('closes emphasis after directories and bare URLs', () => {
  for (const variant of ['prompt', 'reply'] as const) {
    const html = render('Use **src/**. See **https://example.org/**. 目录 *lib/*。', variant);
    assert.ok(html.includes('Use <strong>src/</strong>. See <strong>' +
      '<a href="https://example.org/" class="ws-link">https://example.org/</a></strong>. 目录 <em>lib/</em>。'), html);
    assert.doesNotMatch(html, /\*/);
    assert.ok(render('**https://example.org/**.Next', variant).includes('</a></strong>.Next'));
  }
});

it('skips paired inline code when scanning a link label for its closing bracket', () => {
  const html = render('[查看 `arr[0]`](https://example.org)');
  assert.ok(html.includes('<a href="https://example.org" class="ws-link">查看 <code class="ws-inline-code">arr[0]</code></a>'), html);
  assert.doesNotMatch(html, /\]\(/);
  const nested = render('**[查看 `arr[0]` 和 `let x = "](<img>"`](https://example.org/a(b))**', 'reply');
  assert.match(nested, /<strong><a href="https:\/\/example.org\/a\(b\)".*<\/a><\/strong>/);
  assert.equal(nested.match(/<code /g)?.length, 2);
  assert.doesNotMatch(nested, /<img|\*\*/);
  assert.doesNotMatch(render('[查看 `arr[0]`](javascript:alert(1))'), /<a /);
});

it('uses native GFM emphasis for bare stars and preserves recursive globs in code', () => {
  for (const variant of ['prompt', 'reply'] as const) {
    const bare = render('匹配 **/*.ts、**/*.js', variant);
    assert.ok(bare.includes('匹配 <strong>/*.ts、</strong>/*.js'), bare);
    const code = render('匹配 `**/*.ts`、`**/*.js`', variant);
    assert.ok(code.includes('匹配 <code class="ws-inline-code">**/*.ts</code>、<code class="ws-inline-code">**/*.js</code>'), code);
  }
});

it('ends a numbered list before blank-separated peer bullets but retains nested steps and numbering', () => {
  const peer = render('1. 甲\n\n- 乙');
  assert.ok(peer.includes('<li>甲</li></ol><ul class="ws-md-ul"><li>乙</li></ul>'), peer);
  const numbered = render('3. 甲\n\n   - 子项\n\n1. 乙\n   - 子项二\n\n1. 丙\n \t\n+ 丁');
  assert.ok(numbered.includes('<ol start="3" class="ws-md-ol"><li><p class="ws-md-p">甲</p>' +
    '<ul class="ws-md-ul ws-md-sub"><li>子项</li></ul></li><li><p class="ws-md-p">乙</p>' +
    '<ul class="ws-md-ul ws-md-sub"><li>子项二</li></ul></li><li><p class="ws-md-p">丙</p></li></ol>' +
    '<ul class="ws-md-ul"><li>丁</li></ul>'), numbered);
  const nested = render('1. 甲\n   - 子项\n   - 子项二\n\n- 乙');
  assert.ok(nested.includes('</ul></li></ol><ul class="ws-md-ul"><li>乙</li></ul>'), nested);
  const legacy = render('1. 甲\n- 子项\n2. 乙');
  assert.ok(legacy.includes('<li>甲<ul class="ws-md-ul ws-md-sub"><li>子项</li></ul></li><li>乙</li>'), legacy);
});

it('balances nested brackets in link labels while skipping code and escapes', () => {
  const html = render('[文档 [中文]](https://example.org)');
  assert.ok(html.includes('<a href="https://example.org" class="ws-link">文档 [中文]</a>'), html);
  const mixed = render('[**文档 [中文 [繁体]]** \\] `a[0]]` \\[](https://example.org/a(b))', 'reply');
  assert.ok(mixed.includes('<a href="https://example.org/a(b)" class="ws-link"><strong>文档 [中文 [繁体]]</strong> ' +
    '\\] <code class="ws-inline-code">a[0]]</code> \\[</a>'), mixed);
  assert.equal(mixed.match(/<a /g)?.length, 1);
  assert.doesNotMatch(render('[文档 [<img>]](javascript:alert(1))'), /<a |<img/);
});

it('renders bold commands and absolute paths and preserves wildcards in bare URLs', () => {
  for (const variant of ['prompt', 'reply'] as const) {
    const html = render('**/workstream**、**/usr/bin/git**。Use **src/**. See **https://example.org/**.\n' +
      'https://example.org/search?q=*.ts', variant);
    assert.ok(html.includes('<strong>/workstream</strong>、<strong>/usr/bin/git</strong>。Use <strong>src/</strong>.'), html);
    assert.ok(html.includes('See <strong><a href="https://example.org/" class="ws-link">https://example.org/</a></strong>.'), html);
    assert.ok(html.includes('<a href="https://example.org/search?q=*.ts" class="ws-link">https://example.org/search?q=*.ts</a>'), html);
  }
});

it('keeps fences inside list items, resumes prose and preserves ordered list numbering', () => {
  const code = '<pre class="ws-pre"><code>**literal** `TASK-74` &lt;img&gt;</code></pre>';
  const bullets = render('- ```txt\n  **literal** `TASK-74` <img>\n  ```\n后续 **正文**');
  assert.ok(bullets.includes('<ul class="ws-md-ul"><li>' + code + '</li></ul><p class="ws-md-p">后续 <strong>正文</strong></p>'), bullets);
  const ordered = render('3. 开始\n   - ```txt\n     **literal** `TASK-74` <img>\n     ```\n4. **继续**');
  assert.ok(ordered.includes('<ol start="3" class="ws-md-ol"><li>开始<ul class="ws-md-ul ws-md-sub"><li>' +
    code + '</li></ul></li><li><strong>继续</strong></li></ol>'), ordered);
  const example = '- ```json\n  {"whatWasImplemented":"示例"}\n  ```\n- 正文';
  assert.match(render(example), /<li><pre class="ws-pre"><code>.*whatWasImplemented/);
  assert.doesNotMatch(render(example, 'reply'), /whatWasImplemented/);
  assert.match(render(example, 'reply'), /<li>正文<\/li>/);
});

it('renders GFM quotes, tables, strikethrough, breaks, rules and task lists', () => {
  const html = render('> **引用**\n> ~~删除~~\n\n---\n\n名称 | 值\n--- | ---\n*项目* | `code`\n\n- [x] 完成\n- [ ] 待办');
  assert.match(html, /<blockquote[^>]*><p class="ws-md-p"><strong>引用<\/strong><br\/><del>删除<\/del><\/p><\/blockquote>/);
  assert.match(html, /<hr\/>/);
  assert.match(html, /<div class="ws-md-table-wrap"><table><thead><tr><th>名称<\/th><th>值<\/th><\/tr><\/thead>/);
  assert.match(html, /<tbody><tr><td><em>项目<\/em><\/td><td><code class="ws-inline-code">code<\/code><\/td><\/tr><\/tbody><\/table><\/div>/);
  assert.equal(html.match(/<input [^>]*disabled/g)?.length, 2);
  assert.equal(html.match(/checked=""/g)?.length, 1);
});

it('renders HTML and images literally and never puts task buttons inside links', () => {
  const html = render('<script>alert(1)</script>\n\n![**图**](https://example.org/a.png) <img src=x onerror="evil()">\n' +
    '[点我](javascript:alert(1)) `TASK-74` [**`TASK-74`**](https://example.org)');
  assert.doesNotMatch(html, /<script|<img|<link |href="javascript:/i);
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(html.includes('![**图**](https://example.org/a.png) &lt;img src=x onerror=&quot;evil()&quot;&gt;'));
  assert.equal(html.match(/<button /g)?.length, 1);
  assert.match(html, /class="ws-inline-task">TASK-74<\/button>/);
  assert.match(html, /<a href="https:\/\/example.org" class="ws-link"><strong><code class="ws-inline-code">TASK-74<\/code><\/strong><\/a>/);
});
