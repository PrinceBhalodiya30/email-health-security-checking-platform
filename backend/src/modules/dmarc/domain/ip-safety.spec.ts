import { isPrivateOrReservedIp } from './ip-safety';

describe('isPrivateOrReservedIp (SSRF guard for PTR lookups)', () => {
  it.each([
    '10.0.0.1',
    '127.0.0.1',
    '0.0.0.0',
    '169.254.169.254',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.1.1',
    '100.64.0.1',
    '100.127.255.255',
    '::1',
    '::',
    'fc00::1',
    'fd12:3456::1',
    'fe80::1',
  ])('treats %s as private or reserved', (ip) => {
    expect(isPrivateOrReservedIp(ip)).toBe(true);
  });

  it.each([
    '8.8.8.8',
    '172.32.0.1',
    '172.15.255.255',
    '100.128.0.1',
    '2001:4860:4860::8888',
  ])('allows public address %s', (ip) => {
    expect(isPrivateOrReservedIp(ip)).toBe(false);
  });

  it.each(['not-an-ip', '', '999.1.1.1', 'localhost', '1.2.3'])(
    'fails closed for unparseable input %j',
    (value) => {
      expect(isPrivateOrReservedIp(value)).toBe(true);
    },
  );
});
