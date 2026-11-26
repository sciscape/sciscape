const campaignCategories = [
  { scheme: 'sciscape', code: 'campaign' },
  { scheme: 'sci-campaign', code: 'charter' }, // Previously signed publications.
];

export function isCampaignCategory(category: { scheme: string; code: string }): boolean {
  return campaignCategories.some(({ scheme, code }) => scheme === category.scheme && code === category.code);
}
