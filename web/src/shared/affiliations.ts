import { isValidClaimDomain } from '@sci/core';

export interface Account {
  type: string;
  id: string;
}

export const ACCOUNT_LABELS = { domain: 'Domain', github: 'GitHub', huggingface: 'Hugging Face' } as const;
export type AccountType = keyof typeof ACCOUNT_LABELS;

const DOMAIN_RE = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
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
  const match = /^(github|hf|huggingface):@?(\S+)$/i.exec(input);
  const provider = match?.[1]?.toLowerCase();
  const id = match?.[2];
  if (provider && id) return parseAccountFilter(`${provider === 'hf' ? 'huggingface' : provider}:${id}`);
  // Only profile URLs identify an account; repository and lookalike URLs remain text.
  const profile = /^(?:https?:\/\/)?(?:www\.)?(github\.com|huggingface\.co)\/([^/?#]+)\/?(?:[?#].*)?$/i.exec(input);
  if (!profile) return null;
  return parseAccountFilter(`${profile[1]?.toLowerCase() === 'github.com' ? 'github' : 'huggingface'}:${profile[2]}`);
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
    case 'domain':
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
  return { text: `${type}:${id}` };
}
