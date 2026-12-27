import type { ChargingManager } from 'apify';

/** Charged for every row with a transcript. */
export const TRANSCRIPT_EVENT = 'transcript';
/** Charged once per run, together with its first transcript. A run without a transcript is free. */
export const START_EVENT = 'run-start';

type Charging = Pick<ChargingManager, 'getPricingInfo' | 'getChargedEventCount'>;

/** The start fee has a price and this run hasn't paid it. Apify remembers the charge when a run moves to another machine. */
export function startFeeDue(charging: Charging): boolean {
    const { isPayPerEvent, perEventPrices } = charging.getPricingInfo();
    return isPayPerEvent && (perEventPrices[START_EVENT] ?? 0) > 0 && charging.getChargedEventCount(START_EVENT) === 0;
}

/**
 * Whether the buyer's limit still covers one more transcript, and the start fee with it if that hasn't been charged.
 * Charging past the limit makes Apify abort the run, so this is checked before every charge.
 */
export function canAffordTranscript(charging: Charging): boolean {
    const { isPayPerEvent, maxTotalChargeUsd, perEventPrices } = charging.getPricingInfo();
    if (!isPayPerEvent) return true;
    const spent = Object.entries(perEventPrices).reduce(
        (sum, [event, price]) => sum + price * charging.getChargedEventCount(event),
        0,
    );
    const next = (perEventPrices[TRANSCRIPT_EVENT] ?? 0) + (startFeeDue(charging) ? perEventPrices[START_EVENT] : 0);
    // Prices are fractions of a cent, so sums are compared to a millionth of a dollar.
    return Math.round((spent + next) * 1e6) <= Math.round(maxTotalChargeUsd * 1e6);
}

/**
 * The same counts, plus the transcripts this run had already paid for before a restart that Apify's library forgot.
 * The library writes its counts down once a minute, so after a sudden restart it would spend that part of the buyer's
 * limit twice. The run's own saved rows say what was really charged.
 */
export function withEarlierTranscripts(charging: Charging, paidBefore: number): Charging {
    const forgotten = Math.max(0, paidBefore - charging.getChargedEventCount(TRANSCRIPT_EVENT));
    return {
        getPricingInfo: () => charging.getPricingInfo(),
        getChargedEventCount: (event) =>
            charging.getChargedEventCount(event) + (event === TRANSCRIPT_EVENT ? forgotten : 0),
    };
}

/** Runs jobs strictly one after another, also after one fails, so that two rows can't both spend the last of the budget. */
export function oneAtATime(): <T>(job: () => Promise<T>) => Promise<T> {
    let last: Promise<unknown> = Promise.resolve();
    return async (job) => {
        const turn = last.then(job);
        last = turn.catch(() => null);
        return turn;
    };
}
