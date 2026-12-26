import { describe, expect, it } from 'vitest';

import { extractVideoId, parseVideoPage, parseVtt, pickCaption, toSrt } from '../src/parse.js';

describe('parse', () => {
    it('extracts video id', () => {
        expect(extractVideoId('https://www.tiktok.com/@a/video/7255327059302419738?x=1')).toBe('7255327059302419738');
        expect(extractVideoId('https://example.com')).toBeNull();
    });

    it('parses vtt and srt', () => {
        const segs = parseVtt(
            'WEBVTT\n\n00:00:00.000 --> 00:00:01.500\nHello\n\n00:00:01.500 --> 00:00:03.000\n<c>world</c>\n',
        );
        expect(segs).toEqual([
            { start: 0, end: 1.5, text: 'Hello' },
            { start: 1.5, end: 3, text: 'world' },
        ]);
        expect(toSrt(segs)).toContain('00:00:01,500 --> 00:00:03,000');
    });

    it('parses page and picks caption', () => {
        const data = {
            __DEFAULT_SCOPE__: {
                'webapp.video-detail': {
                    itemInfo: {
                        itemStruct: {
                            id: '1234567890',
                            desc: 'hi #fun',
                            author: { uniqueId: 'bob', nickname: 'Bob' },
                            stats: { playCount: 10, diggCount: 2 },
                            textExtra: [{ hashtagName: 'fun' }],
                            video: {
                                duration: 12,
                                subtitleInfos: [
                                    { LanguageCodeName: 'eng-US', Source: 'MT', Url: 'u1', Format: 'webvtt' },
                                    { LanguageCodeName: 'spa-ES', Source: 'ASR', Url: 'u2', Format: 'webvtt' },
                                ],
                            },
                        },
                    },
                },
            },
        };
        const html = `<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">${JSON.stringify(data)}</script>`;
        const info = parseVideoPage(html, 'x')!;
        expect(info.author).toBe('bob');
        expect(info.hashtags).toEqual(['fun']);
        expect(pickCaption(info.captions, 'en')!.url).toBe('u1');
        expect(pickCaption(info.captions, 'any')!.url).toBe('u2');
    });
});
