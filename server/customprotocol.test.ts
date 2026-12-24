// Exercise the custom-provider selection against a local OpenAI-compatible HTTP endpoint.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { addBody, updateBody } from '../web/providerwizard.ts';
import { complete, LoopHttpError } from './agentloop.ts';
import { loopEndpoint } from './loopturn.ts';
import { ownLoop, type Provider } from './providers.ts';

const entry = { kind: 'anthropic' as const, label: 'Custom endpoint', hint: '', multi: true };
const scenarios = [
  { name: 'keyless endpoint', suffix: '', key: null, model: 'local-model', text: 'Hello' },
  { name: 'authenticated endpoint', suffix: '', key: 'test-key', model: 'local-model', text: 'Hello' },
  { name: 'versioned base URL', suffix: '/v1', key: null, model: 'local-model', text: 'Hello' },
  { name: 'base URL with trailing slash', suffix: '/v1/', key: null, model: 'local-model', text: 'Hello' },
  { name: 'complete endpoint URL', suffix: '/v1/chat/completions', key: null, model: 'local-model', text: 'Hello' },
  { name: 'model identifier with slash', suffix: '', key: null, model: 'vendor/model', text: 'Hello' },
  { name: 'streamed Unicode response', suffix: '', key: null, model: 'local-model', text: 'Hello 🌍' },
  { name: 'bad request', suffix: '', key: null, model: 'local-model', text: '', status: 400 },
  { name: 'unauthorized request', suffix: '', key: 'wrong-key', model: 'local-model', text: '', status: 401 },
  { name: 'rate limited request', suffix: '', key: null, model: 'local-model', text: '', status: 429 },
];

for (const scenario of scenarios) test(`custom OpenAI protocol: ${scenario.name}`, async () => {
  const seen: { url?: string; auth?: string; apiKey?: string | string[]; body: any }[] = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      seen.push({ url: req.url, auth: req.headers.authorization, apiKey: req.headers['x-api-key'], body: JSON.parse(body) });
      if (scenario.status) {
        res.writeHead(scenario.status, { 'content-type': 'application/json' }).end(JSON.stringify({ error: { message: 'mock error' } }));
        return;
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: scenario.text } }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`);
      res.end('data: [DONE]\n\n');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const port = (server.address() as { port: number }).port;
    const values = { baseUrl: `http://127.0.0.1:${port}${scenario.suffix}`, protocol: 'openai', auth: scenario.key ? 'key' : 'none', key: scenario.key ?? '' };
    const selected = addBody(entry, '', values);
    const provider: Provider = { id: 'custom', name: 'Custom', kind: 'anthropic', models: [scenario.model], baseUrl: selected.baseUrl, loop: selected.loop };
    assert.equal(ownLoop(provider), true);
    assert.equal(updateBody(entry, '', { ...values, protocol: 'anthropic' }).loop, false);
    const request = complete({ ...loopEndpoint(provider, scenario.key), model: scenario.model }, [{ role: 'user', content: 'Hi' }], []);
    if (scenario.status) {
      await assert.rejects(request, (error) => error instanceof LoopHttpError && error.status === scenario.status);
    } else {
      const result = await request;
      assert.equal(result.content, scenario.text);
      assert.equal(result.finish, 'stop');
    }
    assert.equal(seen.length, 1);
    assert.equal(seen[0].url, '/v1/chat/completions');
    assert.equal(seen[0].auth, scenario.key ? `Bearer ${scenario.key}` : undefined);
    assert.equal(seen[0].apiKey, scenario.key ?? undefined);
    assert.equal(seen[0].body.model, scenario.model);
    assert.equal(seen[0].body.stream, true);
    assert.deepEqual(seen[0].body.messages, [{ role: 'user', content: 'Hi' }]);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});
