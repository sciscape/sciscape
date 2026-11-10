import { describe, expect, it } from 'vitest';
import { accountBadges } from '../../src/html/components.ts';
import { catalogRow, Harness, ID_A } from '../helpers.ts';

const account = { type: 'domain', id: 'lab.example' };
describe('publisher names', () => {
  it('shows the escaped, isolated name beside its current account', () => {
    const body = accountBadges([{ account, current: true, atAdmission: true }], [{ account, name: '<script>x</script>' }]).value;
    expect(body).toContain('<bdi class="publisher-name"');
    expect(body).toContain('&lt;script&gt;x&lt;/script&gt;');
    expect(body).not.toContain('<script>');
    expect(body).toContain('domain:lab.example');
  });
  it('keeps a lapsed name the catalog still reports; ignores unrelated names and notes', () => {
    const names = [
      { account, name: 'Old name' },
      { account: { type: 'domain', id: 'other.example' }, name: 'Wrong name' },
    ];
    expect(accountBadges([{ account, current: false, atAdmission: true }], names).value).toContain('Old name</bdi>');
    expect(accountBadges([{ account, current: true, atAdmission: true }], names.slice(1)).value).not.toContain('publisher-name');
    expect(accountBadges([{ account, current: true, atAdmission: true }], [{ account, note: 'Not a name' }]).value).not.toContain(
      'publisher-name',
    );
  });
  it('renders names on catalog cards and publication pages', async () => {
    const h = new Harness();
    h.sb.catalog.publications = () => ({
      body: [catalogRow(ID_A, { current_accounts: [account], publisher_names: [{ account, name: 'Andrii Zahorodnii' }] })],
    });
    h.sb.catalog.citations = () => ({ body: [] });
    h.sb.rpc.publication_page_state = () => ({ body: { id: ID_A, state: 'catalog' } });
    for (const path of ['/', `/p/${ID_A}`]) {
      const body = await (await h.call(path)).text();
      expect(body).toContain('Andrii Zahorodnii</bdi>');
      if (path === '/') {
        expect(body).toContain('<span class="account-domain">(<a href="/?domain=lab.example">lab.example</a>)</span>');
        expect(body).not.toContain('domain:lab.example');
      } else {
        expect(body).toContain('domain:lab.example');
      }
    }
  });
});
