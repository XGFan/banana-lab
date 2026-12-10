import { afterEach, describe, expect, it, vi } from 'vitest'
import { api, getModels, fetchParamsSchema } from '../api'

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
