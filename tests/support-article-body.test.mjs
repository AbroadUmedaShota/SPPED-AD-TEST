import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { posix } from 'node:path';
import test from 'node:test';
import {
  normalizeSupportHref,
  renderArticleBody,
  resolveArticleImageSrc,
  stripArticleImages,
} from '../05_support/assets/js/shared/article-body.js';

const readJson = async (path) => JSON.parse(await readFile(path, 'utf8'));
const count = (text, pattern) => (text.match(pattern) || []).length;

test('手順の間に画像を入れても、番号付きの手順が1つの一覧のまま続く', () => {
  const html = renderArticleBody('1. 開く\n![開く画面](open.png)\n2. 押す\n![押す画面](push.png)\n3. 終わり');
  assert.equal(count(html, /<ol/g), 1);
  assert.equal(count(html, /<li>/g), 3);
  assert.match(html, /<li>開く<figure class="article-figure"><img src="\/assets\/img\/help\/open\.png" alt="開く画面"[^>]*><\/figure><\/li>/);
});

test('空行や文章、箇条書きで手順が途切れても、書いた番号から続く', () => {
  for (const between of ['', '\n![図](a.png)\n', '補足の文章です。', '- 補足', '> 注意', '（画像：開く画面）']) {
    const html = renderArticleBody(`1. 開く\n${between}\n2. 押す`);
    assert.match(html, /<ol start="2">\n<li>押す<\/li>/, between);
  }
  assert.doesNotMatch(renderArticleBody('1. A\n\n## 次の手順\n\n1. B'), /start=/);
});

test('箇条書きの画像、単独の画像、文中の画像を表示する', () => {
  assert.match(renderArticleBody('- A\n![図](a.png)\n- B'), /^<ul>\n<li>A<figure[^>]*><img[^>]*><\/figure><\/li>\n<li>B<\/li>\n<\/ul>$/);
  assert.match(renderArticleBody('前\n![図](a.png)\n後'), /^<p>前<\/p>\n<figure[^>]*><img[^>]*><\/figure>\n<p>後<\/p>$/);
  assert.match(renderArticleBody('左の ![印](a.png) を押す'), /^<p>左の <img[^>]*> を押す<\/p>$/);
  assert.equal(count(renderArticleBody('![A](a.png) ![B](b.png)'), /<img /g), 2);
});

test('画像の参照先を決める', () => {
  const base = '/repo/05_support';
  assert.equal(resolveArticleImageSrc('a.png', base), '/repo/05_support/assets/img/help/a.png');
  assert.equal(resolveArticleImageSrc('use001/a.png', base), '/repo/05_support/assets/img/help/use001/a.png');
  assert.equal(resolveArticleImageSrc('/assets/img/news/a.png', base), '/repo/05_support/assets/img/news/a.png');
  assert.equal(resolveArticleImageSrc('https://example.com/a.png', base), 'https://example.com/a.png');
  for (const path of ['', 'javascript:alert(1)', 'data:image/svg+xml,x', 'http://example.com/a.png', '//example.com/a.png']) {
    assert.equal(resolveArticleImageSrc(path, base), '', path);
  }
});

test('本文に書かれた HTML や属性の書き換えを無害にする', () => {
  const html = renderArticleBody('![" onerror="alert(1)](a.png" onload="x)\n<script>alert(1)</script>\n![x](javascript:alert`1`)');
  assert.doesNotMatch(html, /<script/);
  for (const tag of html.match(/<img [^>]*>/g)) {
    assert.match(tag, /^<img src="[^"]*" alt="[^"]*" decoding="async">$/);
  }
  assert.equal(count(html, /<img /g), 1);
});

test('画像の説明の記号は、太字やリンクに変換しない', () => {
  assert.match(renderArticleBody('![**保存**と`QR`](a.png)'), /alt="\*\*保存\*\*と`QR`"/);
});

test('検索の対象や抜粋から画像の記法を除く', () => {
  assert.equal(stripArticleImages('前![図](a.png)後 [記事](b)'), '前後 [記事](b)');
});

test('番号を飛ばした手順も、書いた番号で表示する', () => {
  assert.match(
    renderArticleBody('1. A\n![図](a.png)\n5. B\n6. C'),
    /^<ol>\n<li>A<figure.*<\/figure><\/li>\n<li value="5">B<\/li>\n<li>C<\/li>\n<\/ol>$/,
  );
});

test('画像の記法をリンク先に書いても、属性を抜け出せない', () => {
  const html = renderArticleBody('[リンク](![a](p onfocus=alert(1) autofocus q))');
  assert.doesNotMatch(html, /<a /);
  for (const tag of html.match(/<[a-z][^>]*>/g)) {
    assert.match(tag, /^<(p|img src="[^"]*" alt="a" decoding="async")>$/);
  }
});

test('使えないリンク先は、リンクにせず文字だけを表示する', () => {
  for (const url of ['javascript:alert`1`', 'JaVaScRiPt:alert`1`', ' java\tscript:alert`1`', 'java script:alert`1`', '//example.com/a', '/\\example.com', '\\\\example.com', '\u0001javascript:x', 'data:text/html,x', 'vbscript:x']) {
    assert.equal(normalizeSupportHref(url), '', url);
    assert.equal(renderArticleBody(`[文字](${url})`), '<p>文字</p>', url);
  }
  assert.equal(normalizeSupportHref('https://example.com/a?b=c:d'), 'https://example.com/a?b=c:d');
  assert.equal(normalizeSupportHref(' https://example.com/a b '), 'https://example.com/a b');
  assert.equal(normalizeSupportHref('mailto:a@example.com'), 'mailto:a@example.com');
  assert.equal(normalizeSupportHref('help-content.html?article=use001', '/x'), '/x/help-content/?article=use001');
  assert.equal(normalizeSupportHref('/plans/', '/x'), '/x/plans/');
});

test('画像をリンクで囲める。抜粋には記号を残さない', () => {
  const source = '[![図](a.png)](help.html)';
  assert.match(renderArticleBody(source), /^<p><a href="\/help\/"[^>]*><img [^>]*><\/a><\/p>$/);
  assert.equal(stripArticleImages(`前${source}後`), '前後');
});

// 大文字と小文字の違いも見分ける（Windows では access() が見逃すため）
const existsExactly = async (src) => (await readdir(posix.dirname(src)).catch(() => [])).includes(posix.basename(src));

// 本文が参照している画像の問題（説明が無い・ファイルが無い・使えない文字・記法の崩れ）を集める
const findImageProblems = async (answer) => {
  const problems = [];
  const html = renderArticleBody(answer, { base: '05_support' });
  for (const [, src, alt] of html.matchAll(/<img src="([^"]*)" alt="([^"]*)"/g)) {
    if (!alt.trim()) problems.push(`説明なし: ${src}`);
    if (src.startsWith('https://')) continue;
    if (!/^[A-Za-z0-9._/-]+$/.test(src)) problems.push(`使えない文字: ${src}`);
    else if (!await existsExactly(src)) problems.push(`ファイルなし: ${src}`);
  }
  if (count(answer, /!\[/g) !== count(html, /<img /g)) problems.push('表示されない画像の記法');
  return problems;
};

test('画像の問題を見つけられる', async () => {
  assert.deepEqual(await findImageProblems('![ロゴ](/assets/img/brand/speed-ad-favicon.svg)'), []);
  assert.equal((await findImageProblems('![](/assets/img/brand/speed-ad-favicon.svg)')).length, 1);
  assert.equal((await findImageProblems('![図](missing.png)')).length, 1);
  assert.equal((await findImageProblems('![図](/assets/img/brand/SPEED-AD-favicon.svg)')).length, 1);
  for (const name of ['a#1.png', '50%.png', 'a%20b.png']) {
    assert.equal((await findImageProblems(`![図](${name})`)).length, 1, name);
  }
  assert.equal((await findImageProblems('![図](shot (1).png)')).length, 1);
  assert.equal((await findImageProblems('![a[b]c](a.png)')).length, 1);
});

test('公開中の記事の画像に問題がない', async () => {
  const help = await readJson('05_support/assets/data/help_articles.json');
  const faq = await readJson('05_support/assets/data/faq.json');
  const questions = [...help.categories, ...faq.categories].flatMap((category) => category.questions);
  assert.ok(questions.length > 0);
  for (const { id, answer } of questions) {
    assert.deepEqual(await findImageProblems(answer), [], id);
  }
});
