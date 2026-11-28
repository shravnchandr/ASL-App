import { act, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import * as tf from '@tensorflow/tfjs';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { UseASLClassifierResult } from '../useASLClassifier';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// The model the hook "downloads"; set by each test
const loaded = vi.hoisted(() => ({ model: null as unknown }));
vi.mock('@tensorflow/tfjs', async importOriginal => ({
    ...await importOriginal<typeof import('@tensorflow/tfjs')>(),
    loadLayersModel: async () => loaded.model,
}));

const LABELS = ['a', 'b', 'c'];
const scaler = { mean: Array(63).fill(0), scale: Array(63).fill(1) };
const tinyModel = () => {
    const model = tf.sequential();
    model.add(tf.layers.dense({ inputShape: [63], units: LABELS.length }));
    return model;
};
const files = (scalerOk = true) => vi.fn(async (url: string) => ({
    ok: url.includes('labels') || scalerOk,
    statusText: 'Not Found',
    json: async () => (url.includes('labels') ? LABELS : scaler),
}));
const hand = Array.from({ length: 21 }, (_, i) => ({ x: i / 21, y: 0.5, z: 0 }));

beforeAll(async () => { await tf.setBackend('cpu'); });
beforeEach(() => { vi.resetModules(); });

async function mountHook() {
    const { useASLClassifier } = await import('../useASLClassifier');
    let current: UseASLClassifierResult | undefined;
    function Probe() {
        const result = useASLClassifier();
        useEffect(() => { current = result; });
        return null;
    }
    const root = createRoot(document.createElement('div'));
    await act(async () => { root.render(<Probe />); });
    await act(async () => { await new Promise(r => setTimeout(r, 20)); });
    return { current: () => current!, root };
}

describe('useASLClassifier GPU memory', () => {
    it('frees every tensor of a prediction, also when it fails', async () => {
        const model = tinyModel();
        loaded.model = model;
        vi.stubGlobal('fetch', files());
        const { current, root } = await mountHook();
        expect(current().isLoading).toBe(false);

        const before = tf.memory().numTensors;
        expect(await current().predict(hand)).toMatchObject({ label: expect.any(String) });
        expect(tf.memory().numTensors).toBe(before);

        // Reading the result fails (e.g. the GPU context is lost) after the
        // logits and probabilities exist
        const read = vi.spyOn(tf.Tensor.prototype, 'data').mockRejectedValueOnce(new Error('GPU lost'));
        vi.spyOn(console, 'error').mockImplementation(() => {});
        expect(await current().predict(hand)).toBeNull();
        expect(read).toHaveBeenCalled();
        expect(tf.memory().numTensors).toBe(before);
        vi.restoreAllMocks();
        act(() => root.unmount());
        vi.unstubAllGlobals();
    });

    it('disposes the loaded model when the rest of the bundle fails', async () => {
        const model = tinyModel();
        const dispose = vi.spyOn(model, 'dispose');
        loaded.model = model;
        vi.stubGlobal('fetch', files(false));
        const { current, root } = await mountHook();
        expect(current().error).toContain('Failed to load scaler');
        expect(dispose).toHaveBeenCalled();
        act(() => root.unmount());
        vi.unstubAllGlobals();
    });
});
