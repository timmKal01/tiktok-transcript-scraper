import { describe, expect, it } from 'vitest';

import {
    classifyPage,
    extractVideoId,
    isShortLink,
    parseCaptionFile,
    pickCaption,
    tiktokUrl,
    videoPageUrl,
} from '../src/parse.js';
import { type LoadedPage, oneRowEach, resolveVideo, type Step, type Target, uniqueTargets } from '../src/resolve.js';

const URL_1 = 'https://www.tiktok.com/@bob/video/7323777560788094251';
const VTT = 'WEBVTT\n\n00:00:00.000 --> 00:00:01.500\nHello there\n';
const CREATOR_CAPTION = JSON.stringify({
    utterances: [
        { text: 'is a closer look', start_time: 320, end_time: 2120, words: null },
        { text: ' at my  ladder', start_time: 2121, end_time: 5720 },
        { text: '', start_time: 5721, end_time: 5800 },
    ],
});

// What TikTok really answers for a visitor it wants to check first: HTTP 200, 1.5 KB, no video data.
const CHECK_PAGE = `<!DOCTYPE html><html lang="en"><head><script id="slardar-config" type="application/json">{}</script></head>
<body>Please wait... <p id="wci" class="_wafchallengeid"></p><p id="cs" class="abc"></p></body></html>`;

const page = (detail: unknown) =>
    `<html><script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">${JSON.stringify({
        __DEFAULT_SCOPE__: detail === undefined ? { 'webapp.app-context': {} } : { 'webapp.video-detail': detail },
    })}</script></html>`;
const videoPage = (
    subtitleInfos: unknown[] = [{ LanguageCodeName: 'eng-US', Source: 'ASR', Url: 'cap', Format: 'webvtt' }],
) =>
    page({
        statusCode: 0,
        itemInfo: { itemStruct: { id: '7323777560788094251', author: { uniqueId: 'bob' }, video: { subtitleInfos } } },
    });
const GONE_PAGE = page({ statusCode: 10204, statusMsg: "item doesn't exist" });

/** Answers each try with the next page in the list. An Error in the list is thrown, as a timeout would be. */
function step(via: Step['via'], answers: (string | Error)[], captions: Record<string, string | Error> = { cap: VTT }) {
    const calls = { load: 0, closed: 0 };
    const load = async (): Promise<LoadedPage> => {
        const answer = answers[calls.load++];
        if (answer instanceof Error) throw answer;
        return {
            html: answer,
            httpStatus: 200,
            caption: async (url) => {
                const body = captions[url];
                if (typeof body !== 'string') throw body ?? new Error('404');
                return body;
            },
            close: async () => void calls.closed++,
        };
    };
    return { calls, step: { via, tries: answers.length, load } satisfies Step };
}

describe('telling a blocked page from a missing video', () => {
    it('sees the check page as blocked, although it is HTTP 200', () => {
        expect(classifyPage(CHECK_PAGE, URL_1, 200)).toEqual({ kind: 'blocked', reason: 'TikTok sent its check page' });
    });

    it('sees empty, broken and detail-free pages as blocked', () => {
        expect(classifyPage('', URL_1, 403)).toEqual({
            kind: 'blocked',
            reason: 'no video data in the page (HTTP 403)',
        });
        const cut = '<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">{"a":</script>';
        expect(classifyPage(cut, URL_1).kind).toBe('blocked');
        expect(classifyPage(page(undefined), URL_1).kind).toBe('blocked');
    });

    it('sees a deleted or private video as unavailable, with what TikTok said', () => {
        expect(classifyPage(GONE_PAGE, URL_1)).toEqual({
            kind: 'unavailable',
            reason: "item doesn't exist, code 10204",
        });
    });

    it('reads a normal page', () => {
        const result = classifyPage(videoPage(), URL_1);
        expect(result.kind === 'ok' && result.info.captions).toHaveLength(1);
    });
});

describe('resolveVideo', () => {
    it('stops at the first try that works and never opens the browser', async () => {
        const http = step('http', [videoPage(), videoPage()]);
        const browser = step('browser', [videoPage()]);
        const result = await resolveVideo(URL_1, [http.step, browser.step], { language: 'en' });
        expect(result).toMatchObject({ status: 'ok', via: 'http', attempts: 1, segments: [{ text: 'Hello there' }] });
        expect(http.calls).toEqual({ load: 1, closed: 1 });
        expect(browser.calls.load).toBe(0);
    });

    it('goes on to the browser when plain requests are blocked', async () => {
        const http = step('http', [CHECK_PAGE, new Error('timeout of 25000ms exceeded')]);
        const browser = step('browser', [CHECK_PAGE, videoPage()]);
        const result = await resolveVideo(URL_1, [http.step, browser.step], { language: 'en' });
        expect(result).toMatchObject({ status: 'ok', via: 'browser', attempts: 4 });
        expect(browser.calls.closed).toBe(2);
    });

    it('says blocked only after every try', async () => {
        const http = step('http', [CHECK_PAGE, CHECK_PAGE]);
        const browser = step('browser', [CHECK_PAGE, CHECK_PAGE]);
        const result = await resolveVideo(URL_1, [http.step, browser.step], { language: 'en' });
        expect(result).toEqual({ status: 'blocked', reason: 'TikTok sent its check page', attempts: 4 });
    });

    it('asks twice before calling a video unavailable, and does not need the browser for it', async () => {
        const http = step('http', [GONE_PAGE, GONE_PAGE]);
        const browser = step('browser', [videoPage()]);
        const result = await resolveVideo(URL_1, [http.step, browser.step], { language: 'en' });
        expect(result).toMatchObject({ status: 'unavailable', attempts: 2 });
        expect(browser.calls.load).toBe(0);

        const once = await resolveVideo(URL_1, [step('http', [GONE_PAGE, videoPage()]).step], { language: 'en' });
        expect(once.status).toBe('ok');
        const thenBlocked = await resolveVideo(URL_1, [step('http', [GONE_PAGE, CHECK_PAGE]).step], { language: 'en' });
        expect(thenBlocked.status).toBe('unavailable');
    });

    it('reports a video without captions as that, not as blocked', async () => {
        const result = await resolveVideo(URL_1, [step('http', [videoPage([])]).step], { language: 'en' });
        expect(result).toMatchObject({ status: 'no_captions', attempts: 1 });
        const silent = await resolveVideo(URL_1, [step('http', [videoPage()], { cap: 'WEBVTT\n\n' }).step], {
            language: 'en',
        });
        expect(silent.status).toBe('no_captions');
    });

    it('reads the next caption track when the best one is broken, and retries when all are', async () => {
        const tracks = [
            { LanguageCodeName: 'eng-US', Source: 'LC', Url: 'bad', Format: 'creator_caption' },
            { LanguageCodeName: 'eng-US', Source: 'MT', Url: 'cap', Format: 'webvtt' },
        ];
        const second = await resolveVideo(
            URL_1,
            [step('http', [videoPage(tracks)], { bad: '<html>', cap: VTT }).step],
            { language: 'en' },
        );
        expect(second).toMatchObject({ status: 'ok', caption: { source: 'MT' } });
        const none = await resolveVideo(URL_1, [step('http', [videoPage(), videoPage()], {}).step], { language: 'en' });
        expect(none).toEqual({
            status: 'blocked',
            reason: 'the video page opened, but its caption file did not',
            attempts: 2,
        });
    });

    it('starts no new try once the run has to stop', async () => {
        const http = step('http', [CHECK_PAGE, videoPage()]);
        let asked = 0;
        const result = await resolveVideo(URL_1, [http.step], {
            language: 'en',
            stopReason: () => (asked++ ? 'no time left' : null),
        });
        expect(result).toEqual({ status: 'not_processed', reason: 'no time left' });
        expect(http.calls.load).toBe(1);
    });
});

describe('one row for each link', () => {
    it('saves once per target, whatever happened on the way', async () => {
        const plans: Record<string, (string | Error)[]> = {
            a: [videoPage()],
            b: [CHECK_PAGE, CHECK_PAGE, videoPage()], // the old version saved a "blocked" row and then a second one
            c: [CHECK_PAGE, CHECK_PAGE, CHECK_PAGE, CHECK_PAGE],
            d: [GONE_PAGE, GONE_PAGE],
            e: [videoPage([])],
            f: [new Error('socket hang up'), videoPage()],
            g: [],
        };
        const rows: [string, string][] = [];
        await oneRowEach(
            Object.keys(plans),
            3,
            async (key) => {
                if (key === 'g') throw new Error('unexpected');
                return resolveVideo(URL_1, [step('http', plans[key]).step], { language: 'en' });
            },
            () => ({ status: 'blocked' as const, reason: 'unexpected', attempts: 0 }),
            async (key, result) => void rows.push([key, result.status]),
        );
        expect(rows).toHaveLength(7);
        expect(Object.fromEntries(rows)).toEqual({
            a: 'ok',
            b: 'ok',
            c: 'blocked',
            d: 'unavailable',
            e: 'no_captions',
            f: 'ok',
            g: 'blocked',
        });
    });

    it('looks up a video once when it was pasted in different ways', () => {
        const id = '7323777560788094251';
        const targets: Target[] = [
            { inputUrl: URL_1, id },
            { inputUrl: `${URL_1}?lang=en`, id },
            { inputUrl: 'https://vm.tiktok.com/ZMabc/', id },
            { inputUrl: 'https://example.com', id: null },
            { inputUrl: 'https://example.org', id: null },
        ];
        expect(uniqueTargets(targets).map((t) => t.inputUrl)).toEqual([
            URL_1,
            'https://example.com',
            'https://example.org',
        ]);
    });
});

describe('links and captions', () => {
    it('accepts TikTok links only', () => {
        expect(tiktokUrl('tiktok.com/@a/video/7323777560788094251')?.hostname).toBe('tiktok.com');
        expect(tiktokUrl('https://nottiktok.com/@a/video/7323777560788094251')).toBeNull();
        expect(tiktokUrl('https://example.com/tiktok.com/t/abc')).toBeNull();
        expect(isShortLink('https://vm.tiktok.com/ZMabc/')).toBe(true);
        expect(isShortLink('https://www.tiktok.com/t/ZTabc/')).toBe(true);
        expect(isShortLink('https://example.com/tiktok.com/t/abc')).toBe(false);
        expect(isShortLink(URL_1)).toBe(false);
        // Short links often lead to an address without the creator's name.
        expect(videoPageUrl('https://www.tiktok.com/@/video/7323777560788094251?_r=1', extractVideoId(URL_1)!)).toBe(
            'https://www.tiktok.com/@i/video/7323777560788094251',
        );
        expect(videoPageUrl('https://m.tiktok.com/video/7323777560788094251', extractVideoId(URL_1)!)).toBe(
            'https://www.tiktok.com/@i/video/7323777560788094251',
        );
    });

    it("reads the creator's own captions, which are JSON and not WebVTT", () => {
        expect(parseCaptionFile(CREATOR_CAPTION)).toEqual([
            { start: 0.32, end: 2.12, text: 'is a closer look' },
            { start: 2.121, end: 5.72, text: 'at my ladder' },
        ]);
        expect(parseCaptionFile(VTT)).toHaveLength(1);
        expect(parseCaptionFile('WEBVTT\n')).toEqual([]);
        expect(parseCaptionFile('<html>Access denied</html>')).toBeNull();
        expect(parseCaptionFile('{"message":"expired"}')).toBeNull();
    });

    it('finds a language by its two-letter code', () => {
        const track = (language: string, source = 'ASR') => ({
            language,
            source,
            url: `${language}-${source}`,
            format: 'webvtt',
        });
        const tracks = [track('eng-US'), track('spa-ES', 'MT'), track('deu-DE', 'MT'), track('por-PT', 'MT')];
        expect(pickCaption(tracks, 'es')!.language).toBe('spa-ES');
        expect(pickCaption(tracks, 'de')!.language).toBe('deu-DE');
        expect(pickCaption(tracks, 'pt-BR')!.language).toBe('por-PT');
        expect(pickCaption(tracks, 'ja')!.language).toBe('eng-US');
        expect(pickCaption(tracks, 'any')!.language).toBe('eng-US');
        expect(pickCaption([], 'en')).toBeNull();
    });
});
