/// <reference lib="dom" />
/* global document */
/* eslint-disable no-console -- Benchmark output is the machine-readable result. */
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright';
const [base, epochText, output] = process.argv.slice(2);
const epoch = Number(epochText);
function memory() {
  return readdirSync('/proc')
    .filter((name) => /^\d+$/.test(name))
    .flatMap((pid) => {
      try {
        const command = readFileSync(`/proc/${pid}/cmdline`, 'utf8').replaceAll('\0', ' ');
        if (!command.startsWith('/usr/lib/chromium/chromium ')) {
          return [];
        }
        const text = readFileSync(`/proc/${pid}/smaps_rollup`, 'utf8');
        /** @param {string} key */
        const kb = (key) =>
          Number(new RegExp(`^${key}:\\s+(\\d+)`, 'm').exec(text)?.[1] ?? 0) * 1024;
        return [
          { pid: Number(pid), command, rss: kb('Rss'), pss: kb('Pss'), anonymous: kb('Anonymous') },
        ];
      } catch {
        return [];
      }
    });
}
const browser = await chromium.launch({
  executablePath: '/usr/bin/chromium',
  headless: true,
  args: [
    '--no-sandbox',
    '--disable-dev-shm-usage',
    `--unsafely-treat-insecure-origin-as-secure=${base}`,
  ],
});
const context = await browser.newContext({
  viewport: { width: 1440, height: 1000 },
  serviceWorkers: 'block',
});
const page = await context.newPage();
const cdp = await context.newCDPSession(page);
await cdp.send('Performance.enable');
const browserCDP = await browser.newBrowserCDPSession();
async function workerHeaps() {
  const { targetInfos } = await browserCDP.send('Target.getTargets');
  return Promise.all(
    targetInfos
      .filter((target) => target.type === 'worker')
      .map(async (target) => {
        const { sessionId } = await browserCDP.send('Target.attachToTarget', {
          targetId: target.targetId,
          flatten: false,
        });
        try {
          const result = await new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
              browserCDP.off('Target.receivedMessageFromTarget', receive);
              reject(new Error('Worker heap request timed out'));
            }, 5000);
            /** @param {{sessionId: string, message: string}} event */
            const receive = (event) => {
              if (event.sessionId !== sessionId) {
                return;
              }
              const message = JSON.parse(event.message);
              if (message.id !== 1) {
                return;
              }
              clearTimeout(timer);
              browserCDP.off('Target.receivedMessageFromTarget', receive);
              if (message.error) {
                reject(new Error(JSON.stringify(message.error)));
              } else {
                resolve(message.result);
              }
            };
            browserCDP.on('Target.receivedMessageFromTarget', receive);
            browserCDP
              .send('Target.sendMessageToTarget', {
                sessionId,
                message: JSON.stringify({ id: 1, method: 'Runtime.getHeapUsage' }),
              })
              .catch(reject);
          });
          return { targetId: target.targetId, url: target.url, ...result };
        } finally {
          await browserCDP.send('Target.detachFromTarget', { sessionId });
        }
      }),
  );
}
console.log(
  JSON.stringify({
    phase: 'browser-ready',
    completed: Date.now(),
    memory: memory(),
    metrics: await cdp.send('Performance.getMetrics'),
  }),
);
/** @type {string[]} */
const errors = [];
/** @type {{url: string, status: number}[]} */
const requests = [];
page.on('pageerror', (error) => errors.push(String(error)));
page.on('response', (response) => {
  if (!response.url().includes('/assets/')) {
    requests.push({ url: response.url(), status: response.status() });
  }
});
/** @type {{time: number, processes: ReturnType<typeof memory>}[]} */
const samples = [];
const timer = setInterval(() => samples.push({ time: Date.now(), processes: memory() }), 500);
try {
  for (const route of [
    '@opentelemetry/services',
    '@opentelemetry/services/service-0/overview',
    '@opentelemetry/hosts',
  ]) {
    const started = Date.now();
    const startRequests = requests.length;
    await page.goto(
      `${base}/render/@frames/${route}?from=${new Date(epoch - 3600000).toISOString()}&to=${new Date(epoch).toISOString()}`,
      { waitUntil: 'domcontentloaded' },
    );
    await page.waitForFunction(
      () =>
        ['stable', 'error'].includes(
          document.documentElement.getAttribute('data-noemata-render') ?? '',
        ),
      null,
      { timeout: 90000 },
    );
    const state = await page.getAttribute('html', 'data-noemata-render');
    const text = await page.locator('body').innerText();
    assert.equal(state, 'stable', text);
    assert.deepEqual(errors, []);
    assert(
      !requests.some(({ status }) => status >= 400),
      JSON.stringify(requests.filter(({ status }) => status >= 400)),
    );
    assert(
      route.includes('hosts') ? text.includes('host-') : text.includes('service-0'),
      text.slice(0, 2000),
    );
    const result = {
      route,
      started,
      completed: Date.now(),
      text,
      requests: requests.slice(startRequests),
      workers: page.workers().map((worker) => worker.url()),
      workerHeaps: await workerHeaps(),
      metrics: await cdp.send('Performance.getMetrics'),
      memory: memory(),
    };
    console.log(JSON.stringify(result));
    await page.waitForTimeout(5000);
  }
  await page.waitForTimeout(30000);
} catch (error) {
  console.error(JSON.stringify({ errors, requests, body: await page.locator('body').innerText() }));
  throw error;
} finally {
  clearInterval(timer);
  writeFileSync(output, JSON.stringify(samples));
  await browser.close();
}
