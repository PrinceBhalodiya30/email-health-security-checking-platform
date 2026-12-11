import { SmtpEmailAdapter } from './smtp-email.adapter';

describe('SmtpEmailAdapter.assertTestSafe', () => {
  it('blocks real relays under NODE_ENV=test', () => {
    expect(() =>
      SmtpEmailAdapter.assertTestSafe('test', 'smtp-relay.brevo.com', ''),
    ).toThrow(/non-loopback/);
  });
  it.each(['127.0.0.1', 'localhost', '::1'])('allows loopback %s', (h) => {
    expect(() => SmtpEmailAdapter.assertTestSafe('test', h, '')).not.toThrow();
  });
  it('allows an explicit override and non-test environments', () => {
    expect(() =>
      SmtpEmailAdapter.assertTestSafe('test', 'smtp-relay.brevo.com', 'true'),
    ).not.toThrow();
    expect(() =>
      SmtpEmailAdapter.assertTestSafe('production', 'smtp-relay.brevo.com', ''),
    ).not.toThrow();
  });
});
