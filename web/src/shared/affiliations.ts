import { isValidClaimDomain } from '@sci/core';

export interface Account {
  type: string;
  id: string;
}

export const ACCOUNT_LABELS = { domain: 'Domain', github: 'GitHub', huggingface: 'Hugging Face' } as const;
export type AccountType = keyof typeof ACCOUNT_LABELS;
export type AccountIcon = AccountType | 'chatgpt';

const DOMAIN_RE = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const CHATGPT_SITE_RE = /^sci\.([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)\.chatgpt\.site$/;
const GITHUB_RE = /^[a-z0-9][a-z0-9-]{0,38}$/;
const HUGGING_FACE_RE = /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,94}[A-Za-z0-9])?$/;

function isHuggingFaceHandle(id: string): boolean {
  return HUGGING_FACE_RE.test(id) && !id.includes('..');
}

export function parseAccountFilter(value: string): { type: AccountType; id: string } | null {
  const separator = value.indexOf(':');
  if (separator < 0) return null;
  const type = value.slice(0, separator).trim().toLowerCase();
  const id = value.slice(separator + 1).trim();
  switch (type) {
    case 'chatgpt': {
      const domain = `sci.${id.toLowerCase()}.chatgpt.site`;
      return CHATGPT_SITE_RE.test(domain) ? { type: 'domain', id: domain } : null;
    }
    case 'domain': {
      const domain = id.toLowerCase().replace(/\.$/, '');
      return DOMAIN_RE.test(domain) ? { type, id: domain } : null;
    }
    case 'github': {
      const login = id.toLowerCase();
      return GITHUB_RE.test(login) ? { type, id: login } : null;
    }
    case 'huggingface':
      return isHuggingFaceHandle(id) ? { type, id } : null;
    default:
      return null;
  }
}

export function parseAccountSearch(text: string): ReturnType<typeof parseAccountFilter> {
  const input = text.trim();
  const match = /^(chatgpt|github|hf|huggingface):@?(\S+)$/i.exec(input);
  const provider = match?.[1]?.toLowerCase();
  const id = match?.[2];
  if (provider && id) return parseAccountFilter(`${provider === 'hf' ? 'huggingface' : provider}:${id}`);
  // Only profile URLs identify an account; repository and lookalike URLs remain text.
  const profile = /^(?:https?:\/\/)?(?:www\.)?(github\.com|huggingface\.co)\/([^/?#]+)\/?(?:[?#].*)?$/i.exec(input);
  if (!profile) return null;
  return parseAccountFilter(`${profile[1]?.toLowerCase() === 'github.com' ? 'github' : 'huggingface'}:${profile[2]}`);
}

export function accountFilterDisplay({ type, id }: { type: AccountType; id: string }): {
  label: string;
  text: string;
  icon: AccountIcon;
} {
  const handle = type === 'domain' ? CHATGPT_SITE_RE.exec(id)?.[1] : undefined;
  return handle
    ? { label: 'ChatGPT', text: `@${handle}`, icon: 'chatgpt' }
    : { label: ACCOUNT_LABELS[type], text: type === 'domain' ? id : `@${id}`, icon: type };
}

export function affiliation(account: Account, includeDomainType = false) {
  const { type, id } = account;
  switch (type) {
    case 'github':
      if (GITHUB_RE.test(id)) {
        return { text: id, icon: type, href: `https://github.com/${id}`, label: `GitHub profile: ${id}` };
      }
      break;
    case 'huggingface':
      if (isHuggingFaceHandle(id)) {
        return { text: id, icon: type, href: `https://huggingface.co/${id}`, label: `Hugging Face profile: ${id}` };
      }
      break;
    case 'domain': {
      const handle = CHATGPT_SITE_RE.exec(id)?.[1];
      if (handle) {
        return {
          text: `ChatGPT: @${handle}`,
          icon: 'chatgpt',
          href: `https://chatgpt.com/u/${handle}`,
          label: `ChatGPT profile: @${handle}`,
        };
      }
      if (id.includes('.') && isValidClaimDomain(id)) {
        return {
          text: includeDomainType ? `domain:${id}` : id,
          icon: type,
          href: `https://${id}/`,
          label: `Website: ${id}`,
        };
      }
      break;
    }
  }
  return { text: `${type}:${id}` };
}
