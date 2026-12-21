import { env } from '../env';
import { ProviderError, request } from '../providers/types';

/** SearchAPI.io reads Meta's Ad Library and Google's Ads Transparency Center. Each successful call uses one search. */
export async function searchApi(params: Record<string, string>): Promise<any> {
  const key = env.key('SEARCHAPI_KEY');
  if (!key) throw new ProviderError('permission', 'Competitor search is not set up yet. Add the SearchAPI.io key on the Setup page.');
  // SearchAPI.io gives up after 90 seconds itself, so wait a little longer than that.
  const { status, body } = await request('SearchAPI.io', `https://www.searchapi.io/api/v1/search?${new URLSearchParams(params)}`,
    { headers: { Authorization: `Bearer ${key}` } }, 100_000);
  const said = typeof body?.error === 'string' ? body.error.replace(/[^\w .,:'()-]/g, '').slice(0, 160) : '';
  if (status === 401 || status === 403) throw new ProviderError('permission', 'SearchAPI.io did not accept the key. Check it on the Setup page.');
  if (status === 429) throw new ProviderError('temporary', 'The SearchAPI.io limit for this hour is used up. Puppy tries again later.');
  if (status >= 400) throw new ProviderError('rejected', `SearchAPI.io refused the search${said ? `: ${said}` : ''}.`);
  // "No results" also comes back as an error message on a normal answer.
  return body ?? {};
}
