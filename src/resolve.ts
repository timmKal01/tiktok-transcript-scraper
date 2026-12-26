import { type Caption, classifyPage, parseCaptionFile, rankCaptions, type Segment, type VideoInfo } from './parse.js';

/** A video page that was fetched, with a way to download its caption files from the same place. */
export interface LoadedPage {
    html: string;
    httpStatus: number;
    caption: (url: string) => Promise<string>;
    close?: () => Promise<void>;
}

export interface Step {
    /** Written to the row as "fetchedWith". */
    via: 'http' | 'browser';
    tries: number;
    load: (pageUrl: string) => Promise<LoadedPage>;
}

export type Outcome =
    | { status: 'ok'; info: VideoInfo; caption: Caption; segments: Segment[]; via: Step['via']; attempts: number }
    | { status: 'no_captions'; info: VideoInfo; via: Step['via']; attempts: number }
    | { status: 'unavailable'; reason: string; attempts: number }
    | { status: 'blocked'; reason: string; attempts: number }
    | { status: 'not_processed'; reason: string };

export interface ResolveOptions {
    language: string;
    /** Returns a reason when no new attempt may start (the run's time or budget is nearly used up). */
    stopReason?: () => string | null;
    onRetry?: (attempt: number, via: Step['via'], reason: string) => void;
}

/**
 * Works through every step and every try, and only then gives one answer. It never saves anything itself, so a failed
 * try can't leave a row behind.
 */
export async function resolveVideo(pageUrl: string, steps: Step[], options: ResolveOptions): Promise<Outcome> {
    let attempts = 0;
    let unavailable: string | null = null;
    let lastReason = 'no attempt was made';

    for (const step of steps) {
        for (let n = 1; n <= step.tries; n++) {
            const stop = options.stopReason?.();
            if (stop) return { status: 'not_processed', reason: stop };
            attempts++;
            let page: LoadedPage | undefined;
            try {
                page = await step.load(pageUrl);
                const result = classifyPage(page.html, pageUrl, page.httpStatus);
                if (result.kind === 'ok') {
                    const read = await readCaptions(page, result.info, options.language);
                    if (read === 'none') return { status: 'no_captions', info: result.info, via: step.via, attempts };
                    if (read) return { status: 'ok', info: result.info, ...read, via: step.via, attempts };
                    lastReason = 'the video page opened, but its caption file did not';
                } else if (result.kind === 'unavailable') {
                    // Asked twice, from two addresses, before telling anyone that their video is gone.
                    if (unavailable) return { status: 'unavailable', reason: result.reason, attempts };
                    unavailable = result.reason;
                    lastReason = result.reason;
                } else {
                    lastReason = result.reason;
                }
            } catch (error) {
                lastReason = (error as Error).message.split('\n')[0];
            } finally {
                await page?.close?.();
            }
            options.onRetry?.(attempts, step.via, lastReason);
        }
    }
    if (unavailable) return { status: 'unavailable', reason: unavailable, attempts };
    return { status: 'blocked', reason: lastReason, attempts };
}

/** The best caption file that can be read, 'none' when the video has no spoken captions, or null when all failed. */
async function readCaptions(
    page: LoadedPage,
    info: VideoInfo,
    language: string,
): Promise<{ caption: Caption; segments: Segment[] } | 'none' | null> {
    let failed = false;
    for (const caption of rankCaptions(info.captions, language)) {
        const segments = await page.caption(caption.url).then(parseCaptionFile, () => null);
        if (segments?.length) return { caption, segments };
        if (!segments) failed = true;
    }
    return failed ? null : 'none';
}

/**
 * Runs `work` once for every target, a few at a time, and hands each result to `save` exactly once.
 * A target whose work throws still gets its one row, through `onError`.
 */
export async function oneRowEach<T, R>(
    targets: T[],
    concurrency: number,
    work: (target: T) => Promise<R>,
    onError: (target: T, error: Error) => R,
    save: (target: T, result: R) => Promise<void>,
): Promise<void> {
    const queue = [...targets];
    const worker = async () => {
        while (queue.length) {
            const target = queue.shift()!;
            const result = await work(target).catch((error) => onError(target, error as Error));
            await save(target, result);
        }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, queue.length) }, worker));
}

export interface Target {
    inputUrl: string;
    /** Null when the link can't be read as a TikTok video. */
    id: string | null;
    /** Set when there's nothing to look up. This is then the answer for the link. */
    problem?: { status: 'invalid_url' | 'no_captions'; error: string };
}

/** One target per video: the same video pasted twice, or as a short and a full link, is looked up once. */
export function uniqueTargets(targets: Target[]): Target[] {
    const seen = new Set<string>();
    return targets.filter((t) => {
        const key = targetKey(t);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
    });
}

export function targetKey(t: { id?: string | null; inputUrl: string }): string {
    return t.id ?? t.inputUrl;
}
