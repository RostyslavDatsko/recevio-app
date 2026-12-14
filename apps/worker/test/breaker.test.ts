// My checks for the breaker. A fake clock lets me jump a minute ahead without waiting.
import { describe, expect, it } from 'vitest';
import { type Breaker, createBreaker } from '../src/breaker.ts';

const succeed = () => Promise.resolve('receipt');
const fail = () => Promise.reject(new Error('529 overloaded'));

function setup() {
  let time = 0;
  const breaker = createBreaker({ failuresToOpen: 3, pauseMs: 60_000, now: () => time });
  const wait = (ms: number) => {
    time += ms;
  };
  return { breaker, wait };
}

// The AI fails this many times in a row
async function failures(breaker: Breaker, times: number) {
  for (let i = 0; i < times; i++) {
    await expect(breaker.call(fail)).rejects.toThrow('529 overloaded');
  }
}

describe('createBreaker', () => {
  it('gives back the answer or the error unchanged', async () => {
    const { breaker } = setup();

    expect(await breaker.call(succeed)).toBe('receipt');
    await expect(breaker.call(fail)).rejects.toThrow('529 overloaded');
  });

  it('opens after 3 failures in a row', async () => {
    const { breaker } = setup();

    await failures(breaker, 2);
    expect(breaker.isOpen()).toBe(false);
    await failures(breaker, 1);
    expect(breaker.isOpen()).toBe(true);
  });

  it('starts counting again after a success', async () => {
    const { breaker } = setup();

    await failures(breaker, 2);
    await breaker.call(succeed);
    await failures(breaker, 2);

    expect(breaker.isOpen()).toBe(false);
  });

  it('closes after a minute', async () => {
    const { breaker, wait } = setup();
    await failures(breaker, 3);

    wait(59_999);
    expect(breaker.isOpen()).toBe(true);
    wait(1);
    expect(breaker.isOpen()).toBe(false);
  });

  it('after the pause, one more failure opens it again at once', async () => {
    const { breaker, wait } = setup();
    await failures(breaker, 3);
    wait(60_000);

    await failures(breaker, 1);

    expect(breaker.isOpen()).toBe(true);
  });

  it('after the pause, one success closes it for good', async () => {
    const { breaker, wait } = setup();
    await failures(breaker, 3);
    wait(60_000);

    await breaker.call(succeed);
    await failures(breaker, 2);

    expect(breaker.isOpen()).toBe(false);
  });
});