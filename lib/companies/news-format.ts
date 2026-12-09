// Company news types and labels, with no server imports, for the client components.

export const NEWS_TOPICS = ['funding', 'product', 'customers', 'partnership', 'leadership', 'hiring', 'recognition', 'risk', 'other'] as const
export type NewsTopic = typeof NEWS_TOPICS[number]

export const TOPIC_LABEL: Record<NewsTopic, string> = {
  funding: 'Funding', product: 'Product', customers: 'Customers', partnership: 'Partnership', leadership: 'Leadership',
  hiring: 'Hiring', recognition: 'Recognition', risk: 'Risk', other: 'Other',
}

export interface NewsItem {
  id: string
  companyId: string
  company?: string
  title: string
  summary: string | null
  url: string
  publisher: string | null
  publishedOn: string | null
  topic: NewsTopic
  importance: 1 | 2 | 3
  foundAt: string
}
