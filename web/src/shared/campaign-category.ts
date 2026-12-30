const campaignCategories = [
  { scheme: 'sciscape', code: 'campaign' },
  { scheme: 'sci-campaign', code: 'charter' }, // Previously signed publications.
];

export function isCampaignCategory(category: { scheme: string; code: string }): boolean {
  return campaignCategories.some(({ scheme, code }) => scheme === category.scheme && code === category.code);
}

export function isCampaignUpdateCategory(category: { scheme: string; code: string }): boolean {
  return category.scheme === 'sciscape' && category.code === 'campaign-update';
}

/** Campaign pages and maps already identify the publication type. */
export function campaignDisplayTitle(title: string): string {
  const prefix = 'Campaign: ';
  if (!title.startsWith(prefix)) return title;
  const question = title.slice(prefix.length).trimStart();
  return question.replace(/^\p{Ll}/u, (initial) => initial.toUpperCase()) || title;
}
