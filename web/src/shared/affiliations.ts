export interface Account {
  type: string;
  id: string;
}

export function affiliation(account: Account, includeDomainType = false) {
  const { type, id } = account;
  switch (type) {
    case 'github':
      if (/^[a-z0-9][a-z0-9-]{0,38}$/.test(id)) {
        return { text: id, icon: type, href: `https://github.com/${id}`, label: `GitHub profile: ${id}` };
      }
      break;
    case 'huggingface':
      if (/^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,94}[A-Za-z0-9])?$/.test(id) && !id.includes('..')) {
        return { text: id, icon: type, href: `https://huggingface.co/${id}`, label: `Hugging Face profile: ${id}` };
      }
      break;
    case 'domain':
      return {
        text: includeDomainType ? `domain:${id}` : id,
        icon: type,
        href: `/?${new URLSearchParams({ domain: id })}`,
        label: `Filter publications by domain: ${id}`,
      };
  }
  return { text: `${type}:${id}` };
}
