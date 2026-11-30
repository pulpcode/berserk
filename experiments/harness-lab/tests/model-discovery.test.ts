import { expect, it, vi } from 'vitest';
import { candidateModelPaths, discoverPlatformModels, discoverPlatformModelsWithMeta, testPlatformConnection, validateModelsPath } from '../src/server/model-discovery.js';

it('derives bounded same-origin candidate paths when modelsPath is unset and respects explicit overrides', () => {
  expect(candidateModelPaths({ baseUrl: 'https://provider.invalid/v1', api: 'openai-completions', modelsPath: '/custom/models' })).toEqual(['/custom/models']);
  expect(candidateModelPaths({ baseUrl: 'https://provider.invalid/v1', api: 'openai-completions', modelsPath: undefined })).toEqual(['/v1/models']);
  expect(candidateModelPaths({ baseUrl: 'https://provider.invalid/api/plan/v3', api: 'openai-completions', modelsPath: undefined })).toEqual(['/api/plan/v3/models', '/v1/models']);
  expect(candidateModelPaths({ baseUrl: 'https://provider.invalid', api: 'openai-completions', modelsPath: undefined })).toEqual(['/v1/models', '/models']);
  expect(candidateModelPaths({ baseUrl: 'https://provider.invalid/coding', api: 'anthropic-messages', modelsPath: undefined })).toEqual(['/coding/models', '/coding/v1/models']);
});

it('requests the configured directory using the platform protocol and parses safe IDs with optional capacities', async () => {
  const request = vi.fn<typeof fetch>(async () => Response.json({ data: [
    { id: 'vendor/model-a', display_name: 'Model A', context_length: 131072, max_output_tokens: 16384 },
    { id: 'vendor/model-a' },
    { id: 'model-b', display_name: 'reflects-test-directory-key', context_window: 8192, max_tokens: 8192 },
    { id: 'model-c', name: 'Model C' },
    { id: 'test-directory-key' },
    { id: 'bad model' },
  ] }));
  const transport = vi.fn(() => request);
  const platform = { baseUrl: 'https://provider.invalid/coding/v1', api: 'anthropic-messages', modelsPath: '/coding/v1/models' } as const;
  await expect(discoverPlatformModels(platform, 'test-directory-key', transport)).resolves.toEqual([
    { id: 'vendor/model-a', name: 'Model A', contextWindow: 131072, maxOutputTokens: 16384, specSource: 'directory' },
    { id: 'model-b', contextWindow: 8192 },
    { id: 'model-c', name: 'Model C' },
  ]);
  expect(transport).toHaveBeenCalledWith(expect.objectContaining({ url: 'https://provider.invalid/coding/v1/models',
    headers: { 'x-api-key': 'test-directory-key', 'anthropic-version': '2023-06-01' } }));
  expect(request).toHaveBeenCalledWith('https://provider.invalid/coding/v1/models', expect.any(Object));
  await discoverPlatformModels({ ...platform, api: 'openai-completions', modelsPath: '/v1/models' }, 'other-directory-key', transport);
  expect(transport).toHaveBeenLastCalledWith(expect.objectContaining({ url: 'https://provider.invalid/v1/models', headers: { Authorization: 'Bearer other-directory-key' } }));
});

it('auto-probes up to two same-origin standard paths when modelsPath is unset, falling back only on 404/405', async () => {
  const request = vi.fn<typeof fetch>();
  const transport = vi.fn(() => request);
  const platform = { baseUrl: 'https://gateway.invalid/api/v3', api: 'openai-completions', modelsPath: undefined } as const;

  // 404 on first candidate falls back to /v1/models and reports resolvedPath.
  request
    .mockResolvedValueOnce(new Response('not found', { status: 404 }))
    .mockResolvedValueOnce(Response.json({ data: [{ id: 'custom-a' }] }));
  await expect(discoverPlatformModelsWithMeta(platform, 'auto-key', transport)).resolves.toEqual({
    models: [{ id: 'custom-a' }],
    resolvedPath: '/v1/models',
  });
  expect(request).toHaveBeenNthCalledWith(1, 'https://gateway.invalid/api/v3/models', expect.any(Object));
  expect(request).toHaveBeenNthCalledWith(2, 'https://gateway.invalid/v1/models', expect.any(Object));

  // 401 stops immediately without probing a second candidate.
  request.mockReset();
  request.mockResolvedValueOnce(new Response('unauthorized auto-key', { status: 401 }));
  await expect(discoverPlatformModels(platform, 'auto-key', transport)).rejects.toMatchObject({ code: 'MODEL_DISCOVERY_FAILED', message: expect.stringMatching(/^平台目录返回 HTTP 401/) });
  expect(request).toHaveBeenCalledTimes(1);

  // Both candidates returning 404 reports a clear fallback guidance error.
  request.mockReset();
  request
    .mockResolvedValueOnce(new Response('not found', { status: 404 }))
    .mockResolvedValueOnce(new Response('not found', { status: 404 }));
  await expect(discoverPlatformModels(platform, 'auto-key', transport)).rejects.toMatchObject({
    code: 'MODEL_DISCOVERY_FAILED',
    message: expect.stringContaining('未找到可用的模型目录端点'),
  });
});

it('skips absent credentials and keeps failure responses safe', async () => {
  const request = vi.fn<typeof fetch>(); const transport = vi.fn(() => request);
  const platform = { baseUrl: 'https://provider.invalid/v1', api: 'openai-completions', modelsPath: '/v1/models' } as const;
  await expect(discoverPlatformModels(platform, '', transport)).rejects.toMatchObject({ code: 'MODEL_NOT_CONFIGURED' });
  expect(transport).not.toHaveBeenCalled();
  request.mockResolvedValueOnce(new Response('provider echoed test-key', { status: 401 }));
  await expect(discoverPlatformModels(platform, 'test-key', transport)).rejects.toMatchObject({ code: 'MODEL_DISCOVERY_FAILED', message: expect.stringMatching(/^平台目录返回 HTTP 401/) });
  request.mockResolvedValueOnce(Response.json({ unexpected: [] }));
  await expect(discoverPlatformModels(platform, 'test-key', transport)).rejects.toMatchObject({ code: 'MODEL_DISCOVERY_FAILED', message: expect.stringContaining('格式不受支持') });
  request.mockResolvedValueOnce(Response.json({ data: [] }));
  await expect(discoverPlatformModels(platform, 'test-key', transport)).resolves.toEqual([]);
  for (const path of ['https://other.invalid/models', '//other.invalid/models', '/v1/../models', '/v1/models?key=secret']) expect(() => validateModelsPath(path)).toThrow();
});

it('tests platform connection via read-only directory probe including auto-probing with categorized diagnostics and no key leakage', async () => {
  const request = vi.fn<typeof fetch>();
  const transport = vi.fn(() => request);
  const platform = { baseUrl: 'https://provider.invalid/v1', api: 'openai-completions', modelsPath: '/v1/models' } as const;

  await expect(testPlatformConnection(platform, '', transport)).rejects.toMatchObject({ code: 'MODEL_NOT_CONFIGURED' });
  expect(transport).not.toHaveBeenCalled();

  // Auto-probe when modelsPath is unset falls back cleanly on 404 and reports resolvedPath.
  request
    .mockResolvedValueOnce(new Response('not found', { status: 404 }))
    .mockResolvedValueOnce(Response.json({ data: [{ id: 'model-a' }] }));
  await expect(testPlatformConnection({ baseUrl: 'https://bare.invalid', api: 'openai-completions', modelsPath: undefined }, 'probe-secret-key', transport)).resolves.toMatchObject({
    ok: true, httpStatus: 200, discoveredCount: 1, resolvedPath: '/models', message: expect.stringContaining('通过 /models 连接正常'),
  });

  request.mockResolvedValueOnce(Response.json({ data: [{ id: 'model-a' }, { id: 'model-b' }, { id: 'model-a' }] }));
  await expect(testPlatformConnection(platform, 'probe-secret-key', transport)).resolves.toMatchObject({
    ok: true, httpStatus: 200, discoveredCount: 2, resolvedPath: '/v1/models', message: expect.stringContaining('2 个模型'),
  });

  for (const [status, category] of [
    [401, 'auth'], [403, 'auth'], [402, 'quota'], [429, 'quota'], [404, 'not_found'], [502, 'upstream'],
  ] as const) {
    request.mockResolvedValueOnce(new Response('echo probe-secret-key', { status }));
    const result = await testPlatformConnection(platform, 'probe-secret-key', transport);
    expect(result).toMatchObject({ ok: false, category, httpStatus: status });
    expect(JSON.stringify(result)).not.toContain('probe-secret-key');
  }

  request.mockResolvedValueOnce(Response.json({ unexpected: [] }));
  await expect(testPlatformConnection(platform, 'probe-secret-key', transport)).resolves.toMatchObject({
    ok: false, category: 'upstream', httpStatus: 200,
  });

  request.mockRejectedValueOnce(new Error('network probe-secret-key failed'));
  const net = await testPlatformConnection(platform, 'probe-secret-key', transport);
  expect(net).toMatchObject({ ok: false, category: 'network' });
  expect(JSON.stringify(net)).not.toContain('probe-secret-key');
});
