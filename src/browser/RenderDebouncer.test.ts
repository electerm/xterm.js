/**
 * Copyright (c) 2026 The xterm.js authors. All rights reserved.
 * @license MIT
 */

import { assert } from 'chai';
import { RenderDebouncer } from './RenderDebouncer';
import { ICoreBrowserService } from './services/Services';

describe('RenderDebouncer', () => {
  let frames: FrameRequestCallback[];
  let canceled: number[];
  let calls: string[];
  let debouncer: RenderDebouncer;

  beforeEach(() => {
    frames = [];
    canceled = [];
    calls = [];
    const browserService = {
      window: {
        requestAnimationFrame: (callback: FrameRequestCallback) => frames.push(callback),
        cancelAnimationFrame: (id: number) => canceled.push(id)
      }
    } as unknown as ICoreBrowserService;
    debouncer = new RenderDebouncer(() => calls.push('render'), browserService);
  });

  it('cancels pending work and ignores a late frame on disposal', () => {
    debouncer.refresh(0, 1, 2);
    debouncer.addRefreshCallback(() => calls.push('callback'));
    debouncer.dispose();
    debouncer.dispose();
    assert.deepEqual(canceled, [1]);
    frames[0](0);
    assert.deepEqual(calls, []);
  });

  it('ignores refreshes and callbacks requested after disposal', () => {
    debouncer.dispose();
    debouncer.refresh(0, 1, 2);
    assert.isUndefined(debouncer.addRefreshCallback(() => calls.push('callback')));
    assert.lengthOf(frames, 0);
  });

  it('stops dispatching when a callback disposes the debouncer', () => {
    debouncer.addRefreshCallback(() => debouncer.dispose());
    debouncer.addRefreshCallback(() => calls.push('callback'));
    frames[0](0);
    assert.deepEqual(calls, []);
  });

  it('runs callbacks queued by a callback on the next frame', () => {
    debouncer.refresh(0, 1, 2);
    debouncer.addRefreshCallback(() => {
      calls.push('first');
      debouncer.addRefreshCallback(() => calls.push('second'));
    });
    frames[0](0);
    assert.deepEqual(calls, ['render', 'first']);
    frames[1](0);
    assert.deepEqual(calls, ['render', 'first', 'second']);
  });
});
