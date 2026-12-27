import { setTimeout } from 'node:timers/promises';

import { Actor, ActorInputError, log, type ProxyConfiguration } from 'apify';

import { BrowserLoader } from './browser.js';
import {
    canAffordTranscript,
    oneAtATime,
    START_EVENT,
    startFeeDue,
    TRANSCRIPT_EVENT,
    withEarlierTranscripts,
} from './budget.js';
import { expandShortLink, httpLoader } from './http.js';
import { extractVideoId, isShortLink, tiktokUrl, toSrt, videoPageUrl } from './parse.js';
import { oneRowEach, type Outcome, resolveVideo, type Step, type Target, targetKey, uniqueTargets } from './resolve.js';

interface Input {
    videoUrls?: (string | { url?: string })[];
    language?: string;
    includeSegments?: boolean;
    includeSrt?: boolean;
    proxyConfiguration?: Parameters<typeof Actor.createProxyConfiguration>[0];
}

const CONCURRENCY = 6;
/** Set HTTP_TRIES=0 to test the browser on its own. */
const HTTP_TRIES = Number(process.env.HTTP_TRIES ?? 2);
const BROWSER_TRIES = 2;
const BROWSER_PAGES = 2;
/** No new attempt starts this close to the end of the run: a browser attempt can take most of a minute. */
const TIME_RESERVE_MS = 75_000;
const SAVE_RESERVE_MS = 15_000;

await Actor.init();
Actor.on('aborting', async () => Actor.exit());

const input = await Actor.getInput<Input>().catch((error): Input => {
    if (error instanceof ActorInputError && error.code === 'NOT_FOUND') return {};
    throw error;
});
const language = (input.language ?? 'en').trim() || 'en';
const links = [
    ...new Set(
        (input.videoUrls ?? []).map((u) => String((typeof u === 'string' ? u : u?.url) ?? '').trim()).filter(Boolean),
    ),
];

if (!links.length) {
    const message = 'Nothing to do: add at least one TikTok video link to "videoUrls". This run is free.';
    await Actor.pushData({ rowType: 'note', found: false, status: 'no_input', error: message });
    await Actor.exit(message);
}

const mainProxy = await Actor.createProxyConfiguration(input.proxyConfiguration ?? { useApifyProxy: true });
const browser = new BrowserLoader(await browserProxy(), BROWSER_PAGES);
const steps: Step[] = [
    { via: 'http', tries: HTTP_TRIES, load: httpLoader(mainProxy) },
    { via: 'browser', tries: BROWSER_TRIES, load: browser.load },
];

const startedAt = Date.now();
const timeoutAt = Actor.configuration.timeoutAt?.getTime() ?? Infinity;
const stopAt = timeoutAt - Math.min(TIME_RESERVE_MS, (timeoutAt - startedAt) / 3);

// When Apify moves a run to another machine it starts again with the same dataset. Those videos are done and paid for.
const saved = new Set<string>();
let paidBefore = 0;
for (const row of (await (await Actor.openDataset()).getData({ fields: ['id', 'inputUrl', 'found'] })).items) {
    saved.add(targetKey(row as { id?: string; inputUrl: string }));
    if (row.found) paidBefore++;
}
const charging = withEarlierTranscripts(Actor.getChargingManager(), paidBefore);
if (saved.size) log.info(`Continuing an earlier start of this run: ${saved.size} link(s) already done.`);
// The restart can fall between the first transcript and the start fee. Apify ignores the charge if it was already made.
if (paidBefore && startFeeDue(charging)) await chargeStartFee();

const OVER_BUDGET = "the maximum cost you set for this run doesn't cover another transcript";
const stopReason = () => {
    if (!canAffordTranscript(charging)) return OVER_BUDGET;
    if (Date.now() > stopAt) return 'the run was close to its time limit';
    return null;
};

const targets = uniqueTargets(await readTargets());
const duplicates = links.length - targets.length;
if (duplicates) log.info(`${duplicates} duplicate link(s) skipped: each video gets one row.`);

const counts: Partial<Record<Outcome['status'] | 'invalid_url', number>> = {};
let viaBrowser = 0;
const inTurn = oneAtATime();

await oneRowEach(
    targets.filter((t) => !saved.has(targetKey(t))),
    CONCURRENCY,
    async (target): Promise<Outcome | null> => {
        if (!target.id || target.problem) return null;
        const work = resolveVideo(videoPageUrl(target.inputUrl, target.id), steps, {
            language,
            stopReason,
            onRetry: (attempt, via, reason) =>
                log.info(`${target.inputUrl}: try ${attempt} (${via}) didn't work: ${reason}`),
        });
        // Whatever is still open this close to the end gets its row now, before Apify stops the run.
        return Number.isFinite(timeoutAt) ? Promise.race([work, outOfTime()]) : work;
    },
    (_target, error): Outcome => ({ status: 'blocked', reason: error.message.split('\n')[0], attempts: 0 }),
    save,
);

await browser.close();
const summary = [
    `${counts.ok ?? 0} transcript(s) from ${targets.length} video(s)`,
    `${counts.no_captions ?? 0} without captions`,
    `${counts.unavailable ?? 0} unavailable or private`,
    `${counts.blocked ?? 0} blocked`,
    ...(counts.invalid_url ? [`${counts.invalid_url} not TikTok video links`] : []),
    ...(counts.not_processed ? [`${counts.not_processed} not checked`] : []),
].join(', ');
log.info(`Done in ${Math.round((Date.now() - startedAt) / 1000)} s: ${summary}. ${viaBrowser} needed the browser.`);
await Actor.exit(`${summary}.`);

async function outOfTime(): Promise<Outcome> {
    await setTimeout(Math.max(0, timeoutAt - Date.now() - SAVE_RESERVE_MS), undefined, { ref: false });
    return { status: 'not_processed', reason: 'the run reached its time limit while this link was being read' };
}

/** Saves the one row a link gets. Only a row with a transcript is charged. */
async function save(target: Target, outcome: Outcome | null): Promise<void> {
    const base = { inputUrl: target.inputUrl, id: target.id, scrapedAt: new Date().toISOString() };
    const free = async (rowType: string, status: keyof typeof counts, error: string, more: object = {}) => {
        counts[status] = (counts[status] ?? 0) + 1;
        await Actor.pushData({ rowType, ...base, ...more, found: false, status, error });
    };

    if (!outcome) {
        const { status, error } = target.problem!;
        await free(status === 'no_captions' ? 'transcript' : 'error', status, error);
        return;
    }
    if ('via' in outcome && outcome.via === 'browser') viaBrowser++;
    if (outcome.status === 'unavailable') {
        await free('error', 'unavailable', `Video unavailable or private (free). TikTok says: ${outcome.reason}.`);
    } else if (outcome.status === 'blocked') {
        await free(
            'error',
            'blocked',
            `Blocked after all retries (free): ${outcome.reason}. Running this link again often works.`,
        );
    } else if (outcome.status === 'not_processed') {
        await free('error', 'not_processed', `Not checked (free): ${outcome.reason}.`);
    } else if (outcome.status === 'no_captions') {
        const { captions: _captions, ...meta } = outcome.info;
        await free('transcript', 'no_captions', 'No captions on this video (free).', {
            ...meta,
            fetchedWith: outcome.via,
        });
    } else {
        const { info, caption, segments } = outcome;
        const { captions, ...meta } = info;
        const transcript = segments.map((s) => s.text).join(' ');
        const row = {
            rowType: 'transcript',
            ...base,
            ...meta,
            found: true,
            status: 'ok',
            language: caption.language,
            captionSource: caption.source,
            availableLanguages: [...new Set(captions.map((c) => c.language))],
            transcript,
            wordCount: transcript.split(/\s+/).filter(Boolean).length,
            ...((input.includeSegments ?? true) && { segments }),
            ...(input.includeSrt && { srt: toSrt(segments) }),
            fetchedWith: outcome.via,
        };
        // One at a time, so that two rows can't both spend the last of the budget.
        const problem = await inTurn(async () => {
            if (!canAffordTranscript(charging)) return OVER_BUDGET;
            await Actor.pushData(row, TRANSCRIPT_EVENT);
            if (startFeeDue(charging)) await chargeStartFee();
            return null;
        }).catch((error: Error) => `Apify could not store the row (${error.message.split('\n')[0]})`);
        if (problem) {
            await free('error', 'not_processed', `Not returned (free): ${problem}.`);
        } else {
            counts.ok = (counts.ok ?? 0) + 1;
        }
    }
}

/** The row is already saved here, so a charge that fails is tried again with the next transcript. */
async function chargeStartFee(): Promise<void> {
    await Actor.charge({ eventName: START_EVENT, idempotencyKey: START_EVENT }).catch((error: Error) =>
        log.warning(`The start fee could not be charged yet: ${error.message}`),
    );
}

/** Turns the pasted links into videos. Short links are opened first, so that duplicates can be found by video ID. */
async function readTargets(): Promise<Target[]> {
    const found = new Map<string, Target>();
    const invalid = (inputUrl: string, error: string): Target => ({
        inputUrl,
        id: null,
        problem: { status: 'invalid_url', error },
    });
    await oneRowEach(
        links,
        CONCURRENCY,
        async (inputUrl): Promise<Target> => {
            if (!tiktokUrl(inputUrl)) return invalid(inputUrl, 'Not a TikTok link (free).');
            const short = isShortLink(inputUrl);
            const full = short ? await expandShortLink(inputUrl, mainProxy) : inputUrl;
            const id = full && extractVideoId(full);
            if (!id && short) {
                return invalid(
                    inputUrl,
                    "This short link doesn't lead to a video any more (free). Short links expire, so use the video's full link.",
                );
            }
            if (!id) return invalid(inputUrl, 'This TikTok link does not lead to a video (free).');
            if (!full.includes('/photo/')) return { inputUrl, id };
            return {
                inputUrl,
                id,
                problem: { status: 'no_captions', error: 'This is a photo post, so it has no captions (free).' },
            };
        },
        (inputUrl, error) => invalid(inputUrl, `This short link could not be opened (free): ${error.message}.`),
        async (inputUrl, target) => {
            found.set(inputUrl, target);
        },
    );
    return links.map((link) => found.get(link)!);
}

/** Residential addresses for the browser, unless the buyer brought proxies of their own or switched proxies off. */
async function browserProxy(): Promise<ProxyConfiguration | undefined> {
    const own = input.proxyConfiguration;
    if (own?.proxyUrls?.length || own?.useApifyProxy === false) return mainProxy;
    try {
        return await Actor.createProxyConfiguration({
            groups: ['RESIDENTIAL'],
            countryCode: own?.countryCode ?? own?.apifyProxyCountry,
        });
    } catch (error) {
        log.warning(
            `Residential proxies aren't available on this account, so the browser uses the main proxy: ${(error as Error).message}`,
        );
        return mainProxy;
    }
}
