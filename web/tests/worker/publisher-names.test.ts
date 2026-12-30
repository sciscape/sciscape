import { describe, expect, it } from 'vitest';
import { accountBadges, affiliationLink } from '../../src/html/components.ts';
import { catalogRow, Harness, ID_A, KEY_X } from '../helpers.ts';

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
  it('links publisher names to account search and affiliations to the provider or website', async () => {
    const h = new Harness();
    const github = { type: 'github', id: 'azaho' };
    const huggingface = { type: 'huggingface', id: 'TestLab' };
    const row = catalogRow(ID_A, {
      categories: [{ scheme: 'sciscape', code: 'campaign' }],
      admission_accounts: [account, github, huggingface],
      current_accounts: [account, github, huggingface],
      publisher_names: [
        { account, name: 'Example Lab' },
        { account: github, name: 'Andrii Zahorodnii' },
        { account: huggingface, name: 'Test Lab' },
      ],
    });
    h.sb.catalog.publications = () => ({ body: [row] });
    h.sb.catalog.citations = () => ({ body: [] });
    h.sb.rpc.campaign_directory_page = () => ({ body: { as_of: '2026-11-07T12:00:00Z', rows: [{ ...row, papers_24h: 0 }] } });
    h.sb.rpc.publication_page_state = () => ({ body: { id: ID_A, state: 'catalog' } });
    for (const path of ['/', `/p/${ID_A}`, `/reader?sha=${ID_A}`, '/campaigns']) {
      const response = await h.call(path);
      expect(response.status).toBe(200);
      const body = await response.text();
      expect(body).toContain('Andrii Zahorodnii</bdi>');
      for (const target of ['domain%3Alab.example', 'github%3Aazaho', 'huggingface%3ATestLab']) {
        expect(body).toContain(`class="publisher-link" href="/?account=${target}" rel="nofollow"`);
      }
      expect(body).toContain('href="https://lab.example/" rel="nofollow" aria-label="Website: lab.example"');
      expect(body).toContain('affiliation-icon--domain" aria-hidden="true"></span><bdi>lab.example</bdi>');
      expect(body).toContain(
        'class="account-affiliation">(<a href="https://github.com/azaho" rel="nofollow" aria-label="GitHub profile: azaho"',
      );
      expect(body).toContain('affiliation-icon--github" aria-hidden="true"></span><bdi>azaho</bdi>');
      expect(body).toContain('href="https://huggingface.co/TestLab" rel="nofollow" aria-label="Hugging Face profile: TestLab"');
      expect(body).toContain('affiliation-icon--huggingface" aria-hidden="true"></span><bdi>TestLab</bdi>');
      expect(body).not.toContain('github:azaho');
      expect(body).not.toContain('huggingface:TestLab');
    }
  });
  it('links a publisher name to the shown account when verified after admission', () => {
    const body = accountBadges([{ account, current: true, atAdmission: false }], [{ account, name: 'Example Lab' }], true, KEY_X).value;
    expect(body).toContain('class="publisher-link" href="/?account=domain%3Alab.example"');
    expect(body).toContain('href="https://lab.example/"');
  });
  it('shows a ChatGPT profile on canonical Sites claims and filters by the exact domain', () => {
    const site = { type: 'domain', id: 'sci.researcher.chatgpt.site' };
    const body = accountBadges(
      [{ account: site, current: true, atAdmission: true }],
      [{ account: site, name: 'Researcher' }],
      true,
      KEY_X,
    ).value;
    expect(body).toContain('href="/?account=domain%3Asci.researcher.chatgpt.site"');
    expect(body).toContain('href="https://chatgpt.com/u/researcher" rel="nofollow" aria-label="ChatGPT profile: @researcher"');
    expect(body).toContain('affiliation-icon--chatgpt" aria-hidden="true"></span><bdi>ChatGPT: @researcher</bdi>');
    expect(affiliationLink({ type: 'domain', id: 'other.researcher.chatgpt.site' }).value).toContain('affiliation-icon--domain');
  });
  it('falls back to escaped text for malformed provider handles', () => {
    expect(affiliationLink({ type: 'github', id: '<script>' }).value).toBe('<bdi>github:&lt;script&gt;</bdi>');
    expect(affiliationLink({ type: 'huggingface', id: '../TestLab' }).value).toBe('<bdi>huggingface:../TestLab</bdi>');
    expect(affiliationLink({ type: 'domain', id: 'lab.example@elsewhere.example' }).value).toBe(
      '<bdi>domain:lab.example@elsewhere.example</bdi>',
    );
    expect(affiliationLink({ type: 'domain', id: 'localhost' }).value).toBe('<bdi>domain:localhost</bdi>');
  });
});
