/* eslint-disable @typescript-eslint/no-explicit-any, no-underscore-dangle -- TikTok's page data has no published types. */
export interface Caption {
    language: string;
    source: string;
    url: string;
    format: string;
}

export interface VideoInfo {
    id: string;
    url: string;
    description: string;
    author: string | null;
    authorName: string | null;
    createTime: string | null;
    durationSec: number | null;
    views: number | null;
    likes: number | null;
    comments: number | null;
    shares: number | null;
    hashtags: string[];
    captions: Caption[];
}

export interface Segment {
    start: number;
    end: number;
    text: string;
}

const VIDEO_ID_RE = /\/(?:video|photo)\/(\d{8,})/;

export function extractVideoId(url: string): string | null {
    const m = VIDEO_ID_RE.exec(url);
    return m ? m[1] : null;
}

/** A pasted link as a URL on tiktok.com, or null for any other site. "tiktok.com/..." without https:// is fine. */
export function tiktokUrl(raw: string): URL | null {
    try {
        const url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
        return /(^|\.)tiktok\.com$/i.test(url.hostname) ? url : null;
    } catch {
        return null;
    }
}

export function isShortLink(url: string): boolean {
    const u = tiktokUrl(url);
    return !!u && (/^(vm|vt)\./i.test(u.hostname) || /^\/t\//i.test(u.pathname));
}

/** The page to read for a video. TikTok finds the video by its ID, so the handle can be anything. */
export function videoPageUrl(url: string, id: string): string {
    const handle = /tiktok\.com\/@([^/?#]+)\//i.exec(url)?.[1] ?? 'i';
    return `https://www.tiktok.com/@${handle}/video/${id}`;
}

export type PageResult =
    | { kind: 'ok'; info: VideoInfo }
    /** TikTok answered, and the answer is that this video can't be watched (deleted, private, restricted). */
    | { kind: 'unavailable'; reason: string }
    /** TikTok did not answer the question: a "Please wait..." check page, an error, or a page without video data. */
    | { kind: 'blocked'; reason: string };

/** The rehydration JSON embedded in a TikTok page, or null when the page has none (as on a check page). */
function readPageData(html: string): any {
    const m = /<script[^>]+id="__UNIVERSAL_DATA_FOR_REHYDRATION__"[^>]*>([\s\S]*?)<\/script>/.exec(html);
    if (!m) return null;
    try {
        return JSON.parse(m[1]);
    } catch {
        return null;
    }
}

/**
 * Tells a blocked page from a video that is really gone. Both arrive as HTTP 200, so the status code can't decide:
 * a blocked page has no video data at all, while a missing video has data with its own status code (10204 and others).
 */
export function classifyPage(html: string, url: string, httpStatus = 200): PageResult {
    const data = readPageData(html);
    if (!data) {
        const check = /_wafchallengeid|Please wait\.\.\./.test(html);
        return {
            kind: 'blocked',
            reason: check ? 'TikTok sent its check page' : `no video data in the page (HTTP ${httpStatus})`,
        };
    }
    const detail = data.__DEFAULT_SCOPE__?.['webapp.video-detail'];
    const info = parseItem(detail?.itemInfo?.itemStruct, url);
    if (info) return { kind: 'ok', info };
    if (detail?.statusCode) {
        return { kind: 'unavailable', reason: `${detail.statusMsg || 'no message'}, code ${detail.statusCode}` };
    }
    return { kind: 'blocked', reason: `the page came without the video's details (HTTP ${httpStatus})` };
}

/** Pulls the itemStruct JSON out of a TikTok video page. */
export function parseVideoPage(html: string, url: string): VideoInfo | null {
    return parseItem(readPageData(html)?.__DEFAULT_SCOPE__?.['webapp.video-detail']?.itemInfo?.itemStruct, url);
}

function parseItem(item: any, url: string): VideoInfo | null {
    if (!item?.id) return null;
    const v = item.video ?? {};
    const captions: Caption[] = [];
    for (const s of v.subtitleInfos ?? []) {
        if (s?.Url) {
            captions.push({
                language: s.LanguageCodeName ?? s.LanguageID ?? 'unknown',
                source: s.Source ?? 'unknown',
                url: s.Url,
                format: (s.Format ?? 'webvtt').toLowerCase(),
            });
        }
    }
    for (const c of v.claInfo?.captionInfos ?? []) {
        const u = c?.url ?? c?.urlList?.[0];
        if (u && !captions.some((x) => x.url === u)) {
            captions.push({
                language: c.language ?? 'unknown',
                source: c.captionFormat ?? 'cla',
                url: u,
                format: 'webvtt',
            });
        }
    }
    const st = item.statsV2 ?? item.stats ?? {};
    const num = (x: unknown) => (x === undefined || x === null || x === '' ? null : Number(x));
    return {
        id: String(item.id),
        url: item.author?.uniqueId ? `https://www.tiktok.com/@${item.author.uniqueId}/video/${item.id}` : url,
        description: item.desc ?? '',
        author: item.author?.uniqueId ?? null,
        authorName: item.author?.nickname ?? null,
        createTime: item.createTime ? new Date(Number(item.createTime) * 1000).toISOString() : null,
        durationSec: num(v.duration),
        views: num(st.playCount),
        likes: num(st.diggCount),
        comments: num(st.commentCount),
        shares: num(st.shareCount),
        hashtags: (item.textExtra ?? []).map((t: any) => t?.hashtagName).filter(Boolean),
        captions,
    };
}

/** "eng-US" and "en" both become "en..." : TikTok uses three-letter codes, people type two-letter ones. */
function canonical(code: string): string {
    try {
        return Intl.getCanonicalLocales(code.replace(/_/g, '-'))[0].toLowerCase();
    } catch {
        return code.toLowerCase();
    }
}

/**
 * Caption tracks, best first: the wanted language before the others, and the creator's or TikTok's own captions before
 * machine translations. The later ones are there for when a caption file can't be read.
 */
export function rankCaptions(captions: Caption[], language: string): Caption[] {
    const want = language.trim() && language.toLowerCase() !== 'any' ? canonical(language.trim()) : '';
    const score = (c: Caption) => {
        const has = canonical(c.language);
        const languageMiss = want && !(has === want || has.startsWith(`${want}-`)) ? 1 : 0;
        // "pt-BR" is still better served by "por-PT" than by English.
        const baseMiss = want && has.split('-')[0] !== want.split('-')[0] ? 1 : 0;
        return baseMiss * 4 + languageMiss * 2 + (c.source.toUpperCase() === 'MT' ? 1 : 0);
    };
    return [...captions].sort((a, b) => score(a) - score(b));
}

/** Picks the caption track that best matches the wanted language. Prefers author/ASR over machine translation. */
export function pickCaption(captions: Caption[], language: string): Caption | null {
    return rankCaptions(captions, language)[0] ?? null;
}

/**
 * Reads a caption file: WebVTT, or the JSON TikTok keeps for captions the creator edited ("creator_caption").
 * Returns null when the file is neither (blocked or broken), and [] when it is a real caption file with no words.
 */
export function parseCaptionFile(body: string): Segment[] | null {
    const text = body.replace(/^\uFEFF/, '').trim();
    if (text.startsWith('{')) {
        let data: any;
        try {
            data = JSON.parse(text);
        } catch {
            return null;
        }
        if (!Array.isArray(data?.utterances)) return null;
        return data.utterances
            .map((u: any) => ({
                start: Number(u?.start_time) / 1000,
                end: Number(u?.end_time) / 1000,
                text: String(u?.text ?? '')
                    .replace(/\s+/g, ' ')
                    .trim(),
            }))
            .filter((s: Segment) => s.text && Number.isFinite(s.start) && Number.isFinite(s.end));
    }
    if (text.startsWith('WEBVTT') || text.includes('-->')) return parseVtt(text);
    return null;
}

function ts(t: string): number {
    const p = t.trim().replace(',', '.').split(':').map(Number);
    return p.length === 3 ? p[0] * 3600 + p[1] * 60 + p[2] : p[0] * 60 + p[1];
}

export function parseVtt(vtt: string): Segment[] {
    const out: Segment[] = [];
    const blocks = vtt.replace(/\r/g, '').split(/\n\n+/);
    for (const b of blocks) {
        const lines = b.split('\n');
        const i = lines.findIndex((l) => l.includes('-->'));
        if (i < 0) continue;
        const [a, z] = lines[i].split('-->');
        const text = lines
            .slice(i + 1)
            .join(' ')
            .replace(/<[^>]+>/g, '')
            .replace(/\s+/g, ' ')
            .trim();
        if (!text) continue;
        out.push({ start: ts(a), end: ts(z.trim().split(' ')[0]), text });
    }
    return out;
}

export function toSrt(segs: Segment[]): string {
    const f = (s: number) => {
        const ms = Math.round(s * 1000);
        const h = Math.floor(ms / 3600000);
        const m = Math.floor((ms % 3600000) / 60000);
        const sec = Math.floor((ms % 60000) / 1000);
        const r = ms % 1000;
        const p = (n: number, w = 2) => String(n).padStart(w, '0');
        return `${p(h)}:${p(m)}:${p(sec)},${p(r, 3)}`;
    };
    return segs.map((s, i) => `${i + 1}\n${f(s.start)} --> ${f(s.end)}\n${s.text}\n`).join('\n');
}
