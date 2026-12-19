import {
  redactAuditPayload,
  redactFreeText,
  REDACTED,
} from './redact-audit-payload';

const U1 = 'ed7df943-f10e-4273-afe5-922c54e6bcc9';
const U2 = 'A1B2C3D4-E5F6-4789-8ABC-DEF012345678';
const REAL_TOKEN = 'sk_live_4eC39HqLyjWDarjtT1zdp7dcAbCdEf';

describe('redactAuditPayload UUID handling', () => {
  it('keeps UUID values in JSON objects', () => {
    const out = redactAuditPayload({
      domainId: U1,
      workspaceId: U2,
      serviceJobId: U1,
    });
    expect(out).toEqual({ domainId: U1, workspaceId: U2, serviceJobId: U1 });
  });

  it('keeps UUIDs embedded in strings and arrays', () => {
    expect(redactFreeText(`job ${U1} for domain ${U2}`)).toBe(
      `job ${U1} for domain ${U2}`,
    );
    expect(redactAuditPayload({ ids: [U1, U2] })).toEqual({ ids: [U1, U2] });
  });

  it('still redacts real long tokens, including ones that contain a UUID', () => {
    expect(redactFreeText(`key ${REAL_TOKEN}`)).toBe(`key ${REDACTED}`);
    expect(redactFreeText(`x${U1}`)).toBe(REDACTED); // 37 chars, not a UUID
    expect(redactFreeText(`${U1}-extra`)).toBe(REDACTED);
    expect(redactAuditPayload({ note: 'a'.repeat(40) })).toEqual({
      note: REDACTED,
    });
  });

  it('still redacts sensitive keys even when the value is a UUID', () => {
    const out = redactAuditPayload({
      token: U1,
      secret: U1,
      accessToken: U2,
      webhookUrl: U1,
      domainId: U1,
    });
    expect(out).toEqual({
      token: REDACTED,
      secret: REDACTED,
      accessToken: REDACTED,
      webhookUrl: REDACTED,
      domainId: U1,
    });
  });

  it('still masks emails and URL paths', () => {
    expect(redactFreeText('a.person@example.com')).toBe('a***@example.com');
    expect(redactFreeText('https://hooks.example.com/services/abc')).toBe(
      'https://hooks.example.com/[redacted]',
    );
  });
});
