const campaignCategories = [
  { scheme: 'sciscape', code: 'campaign' },
  { scheme: 'sci-campaign', code: 'charter' }, // Previously signed publications.
];

export function isCampaignCategory(category: { scheme: string; code: string }): boolean {
  return campaignCategories.some(({ scheme, code }) => scheme === category.scheme && code === category.code);
}

// Quote the JSON operand inside PostgREST's logical-filter grammar.
export function campaignCategoryFilter(campaigns: boolean): [string, string] {
  const filters = campaignCategories.map((category) => {
    const operand = JSON.stringify(JSON.stringify([category]));
    return `categories.${campaigns ? 'cs' : 'not.cs'}.${operand}`;
  });
  return [campaigns ? 'or' : 'and', `(${filters.join(',')})`];
}
