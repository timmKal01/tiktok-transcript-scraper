import type { ProxyConfiguration } from 'apify';
import { type Browser, type BrowserContext, chromium } from 'playwright';

import { fetchCaption } from './http.js';
import type { LoadedPage } from './resolve.js';

const DATA_SELECTOR = '#__UNIVERSAL_DATA_FOR_REHYDRATION__';
const OPEN_TIMEOUT_MS = 25_000;
const DATA_TIMEOUT_MS = 30_000;
const CAPTION_TIMEOUT_MS = 15_000;

/** For closing things that may be closed already. */
const ignore = () => undefined;

export async function launchBrowser(): Promise<Browser> {
    return chromium.launch({
        headless: true,
        // Apify's image keeps its Chromium here. Locally, Playwright finds its own or CHROME_PATH says where Chrome is.
        executablePath: process.env.APIFY_DEFAULT_BROWSER_PATH || process.env.CHROME_PATH || undefined,
        args: ['--disable-gpu', '--disable-dev-shm-usage'],
    });
}

/** One visitor: an address and the cookies TikTok gave it. Kept for as long as TikTok keeps answering it. */
interface Visitor {
    context: BrowserContext;
    pages: number;
    retired: boolean;
}

/**
 * The slow way, for pages the plain request couldn't get: one Chromium for the whole run, opened only when it is first
 * needed, with a limit on how many pages are open at once.
 */
export class BrowserLoader {
    #browser?: Promise<Browser>;
    #visitor?: Promise<Visitor>;
    #open = 0;
    #waiting: (() => void)[] = [];

    constructor(
        private readonly proxy: ProxyConfiguration | undefined,
        private readonly maxPages: number,
    ) {}

    load = async (pageUrl: string): Promise<LoadedPage> => {
        await this.#takeSlot();
        let visitor: Visitor | undefined;
        try {
            visitor = await this.#getVisitor();
            visitor.pages++;
            return await this.#visit(visitor, pageUrl);
        } catch (error) {
            await this.#leave(visitor, true);
            throw error;
        }
    };

    async #visit(visitor: Visitor, pageUrl: string): Promise<LoadedPage> {
        const page = await visitor.context.newPage();
        const response = await page.goto(pageUrl, { waitUntil: 'commit', timeout: OPEN_TIMEOUT_MS });
        // A visitor TikTok wants to check gets a "Please wait..." page first. The browser runs it like any visitor's
        // would, and the video page follows by itself. A page that asks a person to do something is left as blocked.
        const found = await page
            .waitForSelector(DATA_SELECTOR, { state: 'attached', timeout: DATA_TIMEOUT_MS })
            .then(async () =>
                page.waitForFunction(
                    (s) => !!document.querySelector(s)?.nextSibling || document.readyState !== 'loading',
                    DATA_SELECTOR,
                    { timeout: 5_000 },
                ),
            )
            .then(() => true)
            .catch(() => false);
        const html = found
            ? `<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__">${await page.locator(DATA_SELECTOR).textContent()}</script>`
            : await page.content();
        return {
            html,
            httpStatus: response?.status() ?? 0,
            caption: async (url) =>
                page
                    .evaluate(
                        async ([u, ms]) => {
                            const r = await fetch(u, { signal: AbortSignal.timeout(ms) });
                            if (!r.ok) throw new Error(`Caption file answered HTTP ${r.status}`);
                            return r.text();
                        },
                        [url, CAPTION_TIMEOUT_MS] as const,
                    )
                    .catch(async () => fetchCaption(url)),
            close: async () => {
                await page.close().catch(ignore);
                await this.#leave(visitor, !found);
            },
        };
    }

    async #getVisitor(): Promise<Visitor> {
        this.#visitor ??= (async () => {
            let browser = await this.#browser;
            if (!browser?.isConnected()) browser = await (this.#browser = launchBrowser());
            const proxyUrl = await this.proxy?.newUrl();
            const context = await browser.newContext({
                locale: 'en-US',
                proxy: proxyUrl ? toPlaywrightProxy(proxyUrl) : undefined,
            });
            // Only the page itself, TikTok's own visitor check and the caption file. A full page is 8 to 17 MB.
            await context.route('**/*', async (route) => {
                const request = route.request();
                const wanted =
                    request.isNavigationRequest() ||
                    (request.resourceType() === 'fetch' && /tiktokcdn|\/video\/tos\//.test(request.url())) ||
                    (request.resourceType() === 'script' && /waf|slardar/.test(request.url()));
                await (wanted ? route.continue() : route.abort()).catch(ignore);
            });
            return { context, pages: 0, retired: false };
        })();
        try {
            return await this.#visitor;
        } catch (error) {
            this.#visitor = undefined;
            throw error;
        }
    }

    /** Frees the page's slot. A blocked visitor isn't used again, and closes once its other pages are done. */
    async #leave(visitor: Visitor | undefined, blocked: boolean): Promise<void> {
        /* eslint-disable no-param-reassign -- the visitor is this class's own record, not the caller's */
        if (visitor) {
            visitor.pages--;
            if (blocked && !visitor.retired) {
                visitor.retired = true;
                this.#visitor = undefined;
            }
            if (visitor.retired && visitor.pages === 0) await visitor.context.close().catch(ignore);
        }
        this.#open--;
        this.#waiting.shift()?.();
    }

    async #takeSlot(): Promise<void> {
        while (this.#open >= this.maxPages) {
            await new Promise<void>((resolve) => {
                this.#waiting.push(resolve);
            });
        }
        this.#open++;
    }

    async close(): Promise<void> {
        await (await this.#browser?.catch(() => undefined))?.close().catch(ignore);
    }
}

function toPlaywrightProxy(proxyUrl: string) {
    const url = new URL(proxyUrl);
    return {
        server: `${url.protocol}//${url.host}`,
        username: decodeURIComponent(url.username) || undefined,
        password: decodeURIComponent(url.password) || undefined,
    };
}
