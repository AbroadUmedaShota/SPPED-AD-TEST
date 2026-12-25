import { escapeHtml } from './escape.js';

// ヘルプ記事・FAQ の本文（簡易 Markdown）を HTML に変換する共通処理。
// 画像は「![画像の説明](ファイル名)」で書き、ファイルは assets/img/help/ に置く。

const IMAGE_DIR = '/assets/img/help/';
const IMAGE_PATTERN = /!\[([^\]]*)\]\(([^)]+)\)/g;
const IMAGE_ONLY_LINE = /^\s*(?:!\[[^\]]*\]\([^)]+\)\s*)+$/;

/** リンク先を返す。使えない指定（javascript: や //host など）は空文字。 */
export function normalizeSupportHref(url, base = '') {
    const cleaned = String(url || '').replace(/[\u0000-\u001f\u007f-\u009f"'<>]/g, '').trim();
    if (/^(https?:|mailto:|tel:|#)/i.test(cleaned)) return cleaned;
    // 空白を挟んだ指定も見逃さないように、空白を除いて判定する。
    const compact = cleaned.replace(/\s/g, '');
    if (/^[a-z][a-z0-9+.-]*:/i.test(compact) || /^[/\\]{2}/.test(compact)) return '';
    if (cleaned.startsWith('/')) return `${base}${cleaned}`;
    if (cleaned.startsWith('help-content.html')) {
        return cleaned.replace(/^help-content\.html/, `${base}/help-content/`);
    }
    if (cleaned === 'help.html') return `${base}/help/`;
    if (cleaned === 'faq.html') return `${base}/faq/`;
    if (cleaned === 'contact.html') return `${base}/contact/`;
    if (cleaned === 'bug-report.html') return `${base}/contact/`;
    return cleaned;
}

/** 画像の参照先を返す。使えない指定（javascript: や //host など）は空文字。 */
export function resolveArticleImageSrc(path, base = '') {
    const cleaned = String(path || '').replace(/\s+/g, ' ').trim();
    if (!cleaned) return '';
    if (/^https:\/\//i.test(cleaned)) return cleaned;
    if (/^[a-z][a-z0-9+.-]*:/i.test(cleaned) || /^[/\\]{2}/.test(cleaned)) return '';
    if (cleaned.startsWith('/')) return `${base}${cleaned}`;
    return `${base}${IMAGE_DIR}${cleaned}`;
}

/** 画像の記法を取り除く。検索や一覧の抜粋に、ファイル名や記号が混ざらないようにする。 */
export function stripArticleImages(rawText) {
    return String(rawText || '')
        .replace(IMAGE_PATTERN, '')
        .replace(/\[\s*\]\([^)]*\)/g, ''); // 画像だけを囲んだリンクの残り
}

/**
 * @param {string} rawText 本文
 * @param {{ base?: string, headingTag?: string, lineBreak?: string }} options
 *   base: サイトのルートまでのパス / headingTag: 「## 」に使うタグ / lineBreak: 段落内の改行の扱い
 */
export function renderArticleBody(rawText, { base = '', headingTag = 'h3', lineBreak = ' ' } = {}) {
    if (!rawText) return '';
    const out = [];
    let listType = null; // 'ul' | 'ol' | null
    let nextNumber = 1; // 番号付きの一覧で、次に表示される番号
    let paragraphBuffer = [];

    const inline = (text) => {
        // 画像は先に退避し、説明文やパスに太字・リンクの変換がかからないようにする。
        const images = [];
        let safe = escapeHtml(text).replace(/\u0000/g, '').replace(IMAGE_PATTERN, (_m, rawAlt, path) => {
            const alt = rawAlt.replace(/\s+/g, ' ');
            const src = resolveArticleImageSrc(path, base);
            images.push(src ? `<img src="${src}" alt="${alt}" decoding="async">` : alt);
            return `\u0000${images.length - 1}\u0000`;
        });
        safe = safe.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
        safe = safe.replace(/`([^`]+)`/g, '<code>$1</code>');
        // [label](url) — url は内部ヘルプ記事・外部URLいずれも許容。内部は相対リンク化。
        // 退避した画像を含む url はリンクにしない（復元した <img> が href の外へ出るのを防ぐ）。
        safe = safe.replace(/\[([^\]]+)\]\(([^)\u0000]+)\)/g, (_m, label, url) => {
            const href = normalizeSupportHref(url, base);
            return href ? `<a href="${href}" class="text-primary hover:underline">${label}</a>` : label;
        });
        return safe.replace(/\u0000(\d+)\u0000/g, (_m, index) => images[Number(index)]);
    };

    const flushParagraph = () => {
        if (paragraphBuffer.length) {
            out.push(`<p>${inline(paragraphBuffer.join('\n')).replace(/\n/g, lineBreak)}</p>`);
            paragraphBuffer = [];
        }
    };
    const closeList = () => {
        if (listType) {
            out.push(`</${listType}>`);
            listType = null;
        }
    };
    const openList = (type, start = 1) => {
        if (listType !== type) {
            closeList();
            // 途中で手順が途切れても、本文に書かれた番号から続ける。
            out.push(type === 'ol' && start !== 1 ? `<ol start="${start}">` : `<${type}>`);
            listType = type;
        }
    };

    for (const raw of String(rawText).split(/\r?\n/)) {
        const line = raw.trimEnd();

        if (!line.trim()) {
            flushParagraph();
            closeList();
            continue;
        }

        // 画像だけの行。手順や箇条書きの直後なら、その項目の中に入れる。
        if (IMAGE_ONLY_LINE.test(line)) {
            flushParagraph();
            const figure = `<figure class="article-figure">${inline(line.trim())}</figure>`;
            if (listType) {
                out[out.length - 1] = out[out.length - 1].replace(/<\/li>$/, () => `${figure}</li>`);
            } else {
                out.push(figure);
            }
            continue;
        }

        let m;
        // 見出し  ## Heading
        m = /^##\s+(.+)$/.exec(line);
        if (m) {
            flushParagraph();
            closeList();
            out.push(`<${headingTag}>${inline(m[1])}</${headingTag}>`);
            continue;
        }

        // 引用  > note
        m = /^>\s+(.+)$/.exec(line);
        if (m) {
            flushParagraph();
            closeList();
            out.push(`<blockquote>${inline(m[1])}</blockquote>`);
            continue;
        }

        // 順序付きリスト  1. item
        m = /^(\d+)\.\s+(.+)$/.exec(line);
        if (m) {
            flushParagraph();
            const number = Number(m[1]);
            if (listType !== 'ol') nextNumber = number;
            openList('ol', number);
            out.push(`<li${number === nextNumber ? '' : ` value="${number}"`}>${inline(m[2])}</li>`);
            nextNumber = number + 1;
            continue;
        }

        // 箇条書き  - item
        m = /^-\s+(.+)$/.exec(line);
        if (m) {
            flushParagraph();
            openList('ul');
            out.push(`<li>${inline(m[1])}</li>`);
            continue;
        }

        // 通常段落
        closeList();
        paragraphBuffer.push(line);
    }
    flushParagraph();
    closeList();

    return out.join('\n');
}
