import { describe, expect, it } from 'vitest';

import { canAffordTranscript, oneAtATime, startFeeDue, withEarlierTranscripts } from '../src/budget.js';

const PRICES = { transcript: 0.0009, 'run-start': 0.002 };

const run = (maxTotalChargeUsd: number, charged: Record<string, number> = {}, perEventPrices = PRICES as object) =>
    ({
        getPricingInfo: () => ({ isPayPerEvent: true, maxTotalChargeUsd, perEventPrices }),
        getChargedEventCount: (event: string) => charged[event] ?? 0,
    }) as Parameters<typeof canAffordTranscript>[0];

describe('start fee', () => {
    it('is due once per run', () => {
        expect(startFeeDue(run(1))).toBe(true);
        expect(startFeeDue(run(1, { 'run-start': 1, transcript: 1 }))).toBe(false);
    });

    it('is not due when it has no price', () => {
        expect(startFeeDue(run(1, {}, { transcript: 0.0009 }))).toBe(false);
    });
});

describe('budget', () => {
    it('covers the first transcript only together with the start fee', () => {
        expect(canAffordTranscript(run(0.0029))).toBe(true);
        expect(canAffordTranscript(run(0.0028))).toBe(false);
    });

    it('covers later transcripts at the transcript price, up to exactly the limit', () => {
        const charged = { 'run-start': 1, transcript: 1 };
        expect(canAffordTranscript(run(0.0038, charged))).toBe(true);
        expect(canAffordTranscript(run(0.0037, charged))).toBe(false);
    });

    it('never stops a run without pay-per-event pricing or without a limit', () => {
        const free = { getPricingInfo: () => ({ isPayPerEvent: false, maxTotalChargeUsd: 0, perEventPrices: {} }) };
        expect(canAffordTranscript({ ...run(0), ...free })).toBe(true);
        expect(canAffordTranscript(run(Infinity, { 'run-start': 1, transcript: 5000 }))).toBe(true);
    });
});

describe('after a restart', () => {
    /** The limit pays for the start fee and 5 transcripts. */
    const limit = 0.0065;

    it('counts the transcripts the library forgot', () => {
        const charged: Record<string, number> = { 'run-start': 1 };
        const charging = withEarlierTranscripts(run(limit, charged), 3);
        expect(canAffordTranscript(charging)).toBe(true);
        charged.transcript = 1;
        expect(canAffordTranscript(charging)).toBe(true);
        charged.transcript = 2;
        expect(canAffordTranscript(charging)).toBe(false);
    });

    it('counts nothing twice when the library remembers all or some of them', () => {
        for (const remembered of [1, 3]) {
            const charging = withEarlierTranscripts(run(limit, { 'run-start': 1, transcript: remembered }), 3);
            expect(charging.getChargedEventCount('transcript')).toBe(3);
        }
    });

    it('leaves the start fee as the library knows it, and changes nothing in a new run', () => {
        expect(startFeeDue(withEarlierTranscripts(run(limit), 3))).toBe(true);
        expect(withEarlierTranscripts(run(limit), 0).getChargedEventCount('transcript')).toBe(0);
    });
});

describe('rows that finish at the same moment', () => {
    it("can't both spend the last of the budget", async () => {
        const charged: Record<string, number> = {};
        const charging = run(0.0029, charged);
        const inTurn = oneAtATime();
        const save = async () =>
            inTurn(async () => {
                if (!canAffordTranscript(charging)) return false;
                await new Promise((done) => setTimeout(done, 2));
                charged.transcript = (charged.transcript ?? 0) + 1;
                if (startFeeDue(charging)) charged['run-start'] = 1;
                return true;
            });
        expect(await Promise.all([save(), save(), save()])).toEqual([true, false, false]);
        expect(charged).toEqual({ transcript: 1, 'run-start': 1 });
    });

    it('keep going after one fails', async () => {
        const inTurn = oneAtATime();
        const failed = inTurn(async () => Promise.reject(new Error('no'))).catch(() => 'failed');
        expect(await Promise.all([failed, inTurn(async () => 'saved')])).toEqual(['failed', 'saved']);
    });
});
