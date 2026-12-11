import { afterEach, describe, expect, it, vi } from 'vitest'
import { api, errorReason, getModels, fetchParamsSchema } from '../api'

describe('prompt snippet api client', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('lists prompt snippets', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify([{ id: 's1', name: 'tone', content_fragments: [] }]), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    )

    const snippets = await api.listPromptSnippets()

    expect(fetchSpy).toHaveBeenCalledWith('/api/prompt-snippets', expect.any(Object))
    expect(snippets).toEqual([{ id: 's1', name: 'tone', content_fragments: [] }])
  })

  it('creates prompt snippet with snake_case fields and optional id', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ id: 's1', name: 'tone', content_fragments: [{ type: 'text', text: 'warm' }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    )

    await api.createPromptSnippet({
      id: 'snippet-1',
      name: 'tone',
      content_fragments: [{ type: 'text', text: 'warm' }],
    })

    expect(fetchSpy).toHaveBeenCalledWith(
      '/api/prompt-snippets',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          id: 'snippet-1',
          name: 'tone',
          content_fragments: [{ type: 'text', text: 'warm' }],
        }),
      })
    )
  })

  it('keeps create behavior unchanged when id is omitted', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ id: 's1', name: 'tone', content_fragments: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    )

    await api.createPromptSnippet({
      name: 'tone',
      content_fragments: [],
    })

    expect(fetchSpy).toHaveBeenCalledWith(
      '/api/prompt-snippets',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          name: 'tone',
          content_fragments: [],
        }),
      })
    )
  })

  it('maps 404 error into ApiError.code', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ error: 'not_found' }), {
        status: 404,
        statusText: 'Not Found',
        headers: { 'Content-Type': 'application/json' },
      })
    )

    await expect(api.deletePromptSnippet('missing-id')).rejects.toMatchObject({
      status: 404,
      code: 'not_found',
    })
  })
})

describe('getModels', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('fetches /api/models and returns the models array', async () => {
    const mockModels = [
      { id: 'gpt-image-2', label: 'GPT Image 2', adapter: 'openai_images', enabled: true },
      { id: 'gemini-3-pro-image', label: 'Gemini 3 Pro Image', adapter: 'gemini_chat_completions', enabled: true },
    ]

    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ models: mockModels }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    )

    const result = await getModels()

    expect(result).toEqual(mockModels)
    expect(globalThis.fetch).toHaveBeenCalledWith('/api/models', expect.any(Object))
  })

  it('surfaces API errors when fetch returns error status', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ error: 'internal' }), {
        status: 500,
        statusText: 'Internal Server Error',
        headers: { 'Content-Type': 'application/json' },
      })
    )

    await expect(getModels()).rejects.toMatchObject({
      status: 500,
    })
  })
})

describe('apiFetch error with fields', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('attaches fields array from 400 error response to ApiError', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          error: 'invalid',
          fields: [{ path: 'params.quality', message: 'must be one of: auto, low, medium, high' }],
        }),
        {
          status: 400,
          statusText: 'Bad Request',
          headers: { 'Content-Type': 'application/json' },
        }
      )
    )

    await expect(api.generate({ mode: 'txt2img', prompt: 'x', model: 'gpt-image-2' })).rejects.toMatchObject({
      status: 400,
      code: 'invalid',
      fields: [{ path: 'params.quality', message: 'must be one of: auto, low, medium, high' }],
    })
  })
})

describe('apiFetch error reasons', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  const rejectionOf = async (promise: Promise<unknown>) => {
    try {
      await promise
    } catch (err) {
      return err as Error
    }
    throw new Error('expected the request to fail')
  }

  const jsonResponse = (body: unknown, status: number) =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

  it('maps a known error code to a short reason and keeps status and code for logic', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse({ error: 'internal' }, 500))

    const err = await rejectionOf(api.deleteResult('r1'))

    expect(err).toMatchObject({ status: 500, code: 'internal', message: '服务器出错' })
    expect(errorReason(err, 'en')).toBe('server error')
  })

  it('keeps the upstream diagnostic text out of the reason but still hands back the saved node', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      jsonResponse({ error: 'upstream', message: 'proxy: dial tcp 127.0.0.1:9: connection refused', node: { id: 'n1' } }, 502)
    )

    const err = await rejectionOf(api.generate({ mode: 'txt2img', prompt: 'x', model: 'gpt-image-2' }))

    expect(err).toMatchObject({ status: 502, code: 'upstream', message: '上游生成失败', node: { id: 'n1' } })
    expect(errorReason(err, 'en')).toBe('upstream service error')
  })

  it('uses the backend message when its code has no phrase', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse({ error: 'quota_exceeded', message: '今日额度已用完' }, 403))

    const err = await rejectionOf(api.deleteResult('r1'))

    expect(err).toMatchObject({ status: 403, code: 'quota_exceeded', message: '今日额度已用完' })
    expect(errorReason(err, 'en')).toBe('今日额度已用完')
  })

  it('falls back to the status code when the body says nothing', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('Bad Gateway', { status: 502, statusText: 'Bad Gateway' }))

    const err = await rejectionOf(api.deleteResult('r1'))

    expect(err).toMatchObject({ status: 502, message: '请求失败（502）' })
    expect(errorReason(err, 'en')).toBe('request failed (502)')
  })

  it('reports a failed fetch as a network failure', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('Failed to fetch'))

    const err = await rejectionOf(api.deleteResult('r1'))

    expect(err).toMatchObject({ network: true, message: '网络连接失败' })
    expect(errorReason(err, 'en')).toBe('network connection failed')
  })

  it('reads errors that did not come from apiFetch as unknown, without their raw text', () => {
    expect(errorReason(new TypeError("Cannot read properties of undefined (reading 'id')"))).toBe('未知错误')
    expect(errorReason('boom', 'en')).toBe('unknown error')
  })
})

describe('fetchParamsSchema', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('returns parsed schema on 200', async () => {
    const schema = { $schema: 'http://json-schema.org/draft-07/schema#', type: 'object', properties: {} }

    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify(schema), {
        status: 200,
        headers: { 'Content-Type': 'application/schema+json' },
      })
    )

    const result = await fetchParamsSchema('gpt-image-2')

    expect(result).toEqual(schema)
    expect(globalThis.fetch).toHaveBeenCalledWith('/api/models/gpt-image-2/params_schema')
  })

  it('rejects with descriptive message on 404', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('Not Found', { status: 404, statusText: 'Not Found' })
    )

    await expect(fetchParamsSchema('unknown-model')).rejects.toThrow('Unknown model: unknown-model')
  })

  it('rejects with descriptive message on 410', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('Gone', { status: 410, statusText: 'Gone' })
    )

    await expect(fetchParamsSchema('disabled-model')).rejects.toThrow('Model disabled: disabled-model')
  })
})
