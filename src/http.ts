import type { ProxyConfiguration } from 'apify';
import axios, { type AxiosRequestConfig } from 'axios';
import { HttpsProxyAgent } from 'https-proxy-agent';

import { extractVideoId, isShortLink, tiktokUrl } from './parse.js';
import type { LoadedPage } from './resolve.js';

const USER_AGENT = 'tiktok-transcript-scraper/0.1 (+https://apify.com/m_ctim/tiktok-transcript-scraper)';
const TIMEOUT_MS = 25_000;

async function get(url: string, proxyUrl: string | undefined, extra: AxiosRequestConfig = {}) {
    return axios.get<string>(url, {
        httpsAgent: proxyUrl ? new HttpsProxyAgent(proxyUrl) : undefined,
        proxy: false,
        // `timeout` alone doesn't cover a body that stops halfway.
        signal: AbortSignal.timeout(TIMEOUT_MS),
        timeout: TIMEOUT_MS,
        responseType: 'text',
        transformResponse: (body) => body,
        validateStatus: () => true,
        headers: { 'User-Agent': USER_AGENT, 'Accept-Language': 'en-US,en;q=0.9' },
        ...extra,
    });
}

/** Caption links are signed and work from any address, so they don't need the proxy the page needed. */
export async function fetchCaption(url: string, proxyUrl?: string): Promise<string> {
    const response = await get(url, proxyUrl);
    if (response.status !== 200) throw new Error(`Caption file answered HTTP ${response.status}`);
    return response.data;
}

/** The fast way: one plain request for the video page, each try from a new address. */
export function httpLoader(proxy: ProxyConfiguration | undefined) {
    return async (pageUrl: string): Promise<LoadedPage> => {
        const proxyUrl = await proxy?.newUrl();
        const page = await get(pageUrl, proxyUrl);
        return {
            html: String(page.data),
            httpStatus: page.status,
            caption: async (url) => fetchCaption(url).catch(async () => fetchCaption(url, proxyUrl)),
        };
    };
}

/** Follows a vm.tiktok.com or tiktok.com/t/ link to the video it stands for, without loading that page. */
export async function expandShortLink(link: string, proxy: ProxyConfiguration | undefined): Promise<string | null> {
    let lastError: Error | undefined;
    for (let attempt = 1; attempt <= 3; attempt++) {
        try {
            const proxyUrl = await proxy?.newUrl();
            let url = tiktokUrl(link)!.href;
            for (let hop = 0; hop < 4 && isShortLink(url); hop++) {
                const { status, headers } = await get(url, proxyUrl, { maxRedirects: 0 });
                if (status < 300 || status >= 400 || !headers.location)
                    throw new Error(`Short link answered HTTP ${status}`);
                url = new URL(String(headers.location), url).href;
            }
            return tiktokUrl(url) && extractVideoId(url) ? url : null;
        } catch (error) {
            lastError = error as Error;
        }
    }
    throw lastError;
}
