import { pathOnly, scrubText } from './log-scrubber';

describe('scrubText', () => {
  it.each([
    ['Authorization: Bearer abc.DEF-123', 'abc.DEF-123'],
    ['db postgresql://app:p%40ss@db.internal:5432/ehp failed', 'p%40ss'],
    ['redis://:hunter2@cache:6379', 'hunter2'],
    ['key sk_test_51AbCdEf', '51AbCdEf'],
    ['hook whsec_AbCdEf12345', 'AbCdEf12345'],
    ['jwt eyJhbGciOiJIUzI1.eyJzdWIiOiIxMjM0NTY.SflKxwRJSMeKKF2QT4', 'eyJzdWIi'],
    ['cookie ehp_refresh=REFRESHVALUE; Path=/', 'REFRESHVALUE'],
    ['GET /auth/verify?token=MAGIC123&next=/x', 'MAGIC123'],
    ['callback?code=OAUTHCODE&state=S', 'OAUTHCODE'],
    ['body {"client_secret":"CSVALUE","x":1}', 'CSVALUE'],
    ['body {"access_token": "ATVALUE"}', 'ATVALUE'],
    ['form password=PWVALUE&user=u', 'PWVALUE'],
    ['Authorization: Basic dXNlcjpwYXNzd29yZA==', 'dXNlcjpwYXNzd29yZA'],
  ])('redacts %s', (input, secret) => {
    expect(scrubText(input)).not.toContain(secret);
  });

  it.each([
    'Scan 123 complete for example.com page=2 sort=name',
    'Invalid token supplied',
    'token expired for user, retry',
    'tokenCount=3 passed=true',
    'secrets rotated; keyboard=us',
  ])('leaves ordinary text alone: %s', (text) => {
    expect(scrubText(text)).toBe(text);
  });
});

describe('pathOnly', () => {
  it('drops query and fragment', () => {
    expect(pathOnly('/api/x?token=1#frag')).toBe('/api/x');
    expect(pathOnly('/api/x')).toBe('/api/x');
    expect(pathOnly(undefined)).toBe('');
  });
});
