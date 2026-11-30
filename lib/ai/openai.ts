import OpenAI from 'openai'
import { effortForModel } from './model-families'
import type { AIProvider, AIModel, AIResult, CreateMessageParams, CreateChatParams, ContentBlock, AIEffort } from './types'

export class OpenAIProvider implements AIProvider {
  private client: OpenAI
  private customBaseURL: boolean

  constructor(apiKey: string, baseURL?: string) {
    this.client = new OpenAI({ apiKey, ...(baseURL ? { baseURL } : {}) })
    this.customBaseURL = !!baseURL
  }

  async createMessage(params: CreateMessageParams): Promise<AIResult> {
    const userContent = typeof params.content === 'string'
      ? params.content
      : toOpenAIContent(params.content)

    const messages: OpenAI.ChatCompletionMessageParam[] = []

    if (params.system) {
      messages.push({ role: 'system', content: params.system })
    }

    messages.push({ role: 'user', content: userContent })

    const response = await this.client.chat.completions.create(
      {
        model: params.model,
        ...this.tokenLimit(params.maxTokens),
        ...reasoningEffort(params.model, params.effort),
        messages,
      },
      { signal: params.signal },
    )

    return {
      text: response.choices[0]?.message?.content ?? '',
      usage: {
        inputTokens: response.usage?.prompt_tokens ?? 0,
        outputTokens: response.usage?.completion_tokens ?? 0,
      },
      truncated: response.choices[0]?.finish_reason === 'length',
    }
  }

  async createChat(params: CreateChatParams): Promise<AIResult> {
    const messages: OpenAI.ChatCompletionMessageParam[] = []

    if (params.system) {
      messages.push({ role: 'system', content: params.system })
    }

    for (const m of params.messages) {
      messages.push({ role: m.role, content: m.content })
    }

    const response = await this.client.chat.completions.create(
      {
        model: params.model,
        ...this.tokenLimit(params.maxTokens),
        ...reasoningEffort(params.model, params.effort),
        messages,
      },
      { signal: params.signal },
    )

    return {
      text: response.choices[0]?.message?.content ?? '',
      usage: {
        inputTokens: response.usage?.prompt_tokens ?? 0,
        outputTokens: response.usage?.completion_tokens ?? 0,
      },
      truncated: response.choices[0]?.finish_reason === 'length',
    }
  }

  async testConnection(): Promise<void> {
    if (this.customBaseURL) {
      // For a custom base URL (OpenRouter), list models to verify connectivity
      const list = await this.client.models.list()
      const models: OpenAI.Model[] = []
      for await (const model of list) {
        models.push(model)
        break // just need one to verify
      }
      if (models.length === 0) throw new Error('No models available')
      return
    }
    // Listing models proves the key works without naming a model, which would go stale when
    // OpenAI retires it.
    const page = await this.client.models.list()
    if (page.data.length === 0) throw new Error('No models available')
  }

  /**
   * OpenAI's own API takes `max_completion_tokens`: its reasoning models (o-series, gpt-5 and
   * later) reject `max_tokens` outright, and the older chat models accept either. A custom base
   * URL (OpenRouter and other OpenAI-compatible endpoints) keeps `max_tokens`, which they all take.
   */
  private tokenLimit(maxTokens: number): { max_completion_tokens: number } | { max_tokens: number } {
    return this.customBaseURL ? { max_tokens: maxTokens } : { max_completion_tokens: maxTokens }
  }

  async listModels(): Promise<AIModel[]> {
    const list = await this.client.models.list()
    const models: OpenAI.Model[] = []
    for await (const model of list) {
      models.push(model)
    }

    if (this.customBaseURL) {
      // For a custom base URL (OpenRouter), return all models
      return models
        .sort((a, b) => b.created - a.created)
        .map(m => ({ id: m.id, name: m.id }))
    }

    return models
      .filter(m => /^(gpt|chatgpt|o\d)/.test(m.id))
      .sort((a, b) => b.created - a.created)
      .map(m => ({ id: m.id, name: m.id }))
  }
}

// `reasoning_effort` is a reasoning-model parameter; the chat models before it reject the field.
function reasoningEffort(model: string, effort: AIEffort | undefined): { reasoning_effort?: 'low' | 'medium' | 'high' } {
  const accepted = effortForModel('openai', model, effort)
  return accepted && accepted !== 'max' ? { reasoning_effort: accepted } : {}
}

function toOpenAIContent(blocks: ContentBlock[]): OpenAI.ChatCompletionContentPart[] {
  const parts: OpenAI.ChatCompletionContentPart[] = []

  for (const block of blocks) {
    switch (block.type) {
      case 'text':
        parts.push({ type: 'text', text: block.text })
        break
      case 'image':
        parts.push({
          type: 'image_url',
          image_url: { url: `data:${block.mediaType};base64,${block.data}` },
        })
        break
      case 'document':
        // PDFs are not natively supported by OpenAI — extracted text is already
        // included in the text content blocks, so we skip document blocks.
        break
    }
  }

  return parts
}
