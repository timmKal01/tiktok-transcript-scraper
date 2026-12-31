# TikTok Transcript & Captions Scraper | $0.90 per 1,000

Paste TikTok video links and get what was said as clean text, with timestamps, optional SRT subtitles, and the video's stats: views, likes, comments, shares, hashtags and author.

- **$0.90 per 1,000 transcripts, plus $0.002 per run.** You pay only when a transcript comes back: 100 transcripts in one run cost $0.092. Videos without captions, deleted or private videos, and errors are free, and so is a run that finds no transcript at all.
- **One row per video.** Paste the same video twice, or once as a short link and once as a full one, and you still get one row and one charge.
- **No login, no cookies, no API key.**
- **TikTok's own captions**, including the ones creators typed or corrected themselves, so there is no per-minute speech-to-text fee.

## Input

```json
{
    "videoUrls": ["https://www.tiktok.com/@meyers.makes/video/7388315338636676358"],
    "language": "en",
    "includeSegments": true,
    "includeSrt": false
}
```

| Field                | What it does                                                                                                                                               |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `videoUrls`          | Full links (`tiktok.com/@user/video/123`) or short ones (`vm.tiktok.com/...`, `tiktok.com/t/...`).                                                         |
| `language`           | Two-letter code such as `en`, `es` or `de`. If the video has no captions in that language, you get its original captions. `any` always takes the original. |
| `includeSegments`    | Adds every caption line with its start and end in seconds. On by default.                                                                                  |
| `includeSrt`         | Adds the transcript as SRT subtitle text.                                                                                                                  |
| `proxyConfiguration` | Leave it as it is. Apify's automatic proxy works best for the fast first try.                                                                              |

## Output

A real row, with the long description and hashtags shortened:

```json
{
    "rowType": "transcript",
    "inputUrl": "https://www.tiktok.com/@meyers.makes/video/7388315338636676358",
    "id": "7388315338636676358",
    "scrapedAt": "2026-12-26T09:49:51.321Z",
    "url": "https://www.tiktok.com/@meyers.makes/video/7388315338636676358",
    "description": "Homemade ladder jack, here's a closer look at the jack...",
    "author": "meyers.makes",
    "authorName": "Meyers.makes",
    "createTime": "2024-07-06T00:37:02.000Z",
    "durationSec": 11,
    "views": 1500000,
    "likes": 16200,
    "comments": 194,
    "shares": 7541,
    "hashtags": ["ladderjack", "ladder", "ladderwork"],
    "found": true,
    "status": "ok",
    "language": "eng-US",
    "captionSource": "LC",
    "availableLanguages": ["eng-US"],
    "transcript": "is a closer look at my homemade ladder Jack that allows you to work safely from a ladder...",
    "wordCount": 49,
    "segments": [
        { "start": 0.32, "end": 2.12, "text": "is a closer look at my homemade ladder Jack" },
        {
            "start": 2.121,
            "end": 5.72,
            "text": "that allows you to work safely from a ladder or use ladders as scaffolding"
        }
    ],
    "fetchedWith": "http"
}
```

`captionSource` says who wrote the captions: `ASR` is TikTok's speech recognition, `LC` is the creator, and `MT` is a machine translation. Captions are returned as TikTok has them, mistakes included.

### When there is no transcript

Every link still gets its row, with `found: false`, a `status` you can filter on and the reason in `error`. All of these are free.

| `status`        | Meaning                                                                                                                                                |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `no_captions`   | The video plays, but has no captions. Usually there is no speech, or the creator turned captions off.                                                  |
| `unavailable`   | TikTok says the video is deleted, private or restricted. It is asked twice before you get this answer.                                                 |
| `blocked`       | TikTok did not show the video in any of the tries, the browser included. Running the link again often works.                                           |
| `invalid_url`   | The link is not a TikTok video, or it is a short link that has expired. Short links stop working after a while, so use the full link for older videos. |
| `not_processed` | The run reached its time limit, or the maximum cost you set doesn't cover another transcript.                                                          |

## How it works

1. **A plain request first.** The Actor asks TikTok for the video's public page and reads the data in it. This takes about a second.
2. **Blocked? It asks once more** from another address.
3. **Still blocked? A real browser takes over.** The Actor opens the page in Chromium through a residential proxy, reads the same data, and downloads the caption file from inside the page. The browser opens only when a page needs it, stays open for the rest of the run, and loads two pages at a time. Rows that needed it say `"fetchedWith": "browser"`.
4. **Only then is the row saved.** A failed try never leaves a row behind, and is never charged.

## How long a run takes

- **Starting up:** a few seconds, or about 20 when Apify has to load the Actor onto a new server first.
- **Normal videos:** about 100 a minute.
- **Videos that need the browser:** 3 to 20 seconds each, two at a time.

A run that gets close to its time limit stops cleanly and lists the links it didn't reach. For thousands of links, raise the run's timeout.

## Pricing

| Event        | Price   | When                                    |
| ------------ | ------- | --------------------------------------- |
| `transcript` | $0.0009 | For each row with a transcript          |
| `run-start`  | $0.002  | Once per run, with its first transcript |

The start fee covers starting the server, so it's cheaper to put many links in one run than to start a run for each link. If you set a maximum cost, the run never goes over it.

## Good for

Content research, turning videos into posts and newsletters, studying hooks, subtitles, and feeding what was said in videos to an AI model.

## Related Actors

- [YouTube Transcript & Subtitles Scraper](https://apify.com/m_ctim/youtube-transcript-scraper)
- [YouTube Channel & Shorts Scraper](https://apify.com/m_ctim/youtube-channel-shorts-scraper)
- [Instagram Reels Transcript Scraper](https://apify.com/m_ctim/instagram-reels-transcript-scraper)
- [Audio to Text & Podcast Transcription](https://apify.com/m_ctim/audio-to-text-transcriber)

Something wrong or missing? Open an issue in the Issues tab and include the video link.
