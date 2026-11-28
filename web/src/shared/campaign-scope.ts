import { DIGEST_RE } from './ids.ts';

export const CAMPAIGN_FIELDS = {
  neuroscience: { title: 'Neuroscience', icon: 'brain' },
  mathematics: { title: 'Mathematics', icon: 'pi' },
  astronomy: { title: 'Astronomy', icon: 'orbit' },
  physics: { title: 'Physics', icon: 'wave' },
} as const;

export type CampaignField = keyof typeof CAMPAIGN_FIELDS;

export function isCampaignField(value: string): value is CampaignField {
  return Object.hasOwn(CAMPAIGN_FIELDS, value);
}

export function parseCampaignScope(value: string): string | null {
  const id = value.replace(/^(?:sci:)?sha256:/, '');
  return DIGEST_RE.test(id) ? id : isCampaignField(value) ? value : null;
}

export function campaignSearchPath(value: string): string {
  return `/?campaign=${encodeURIComponent(value)}`;
}
