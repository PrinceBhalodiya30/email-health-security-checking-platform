import { evaluateDmarcLiveStatus } from './dmarc-live-status';

const ADDR = 'dmarc-abc@reports.example.net';

describe('evaluateDmarcLiveStatus', () => {
  it('reports no record as not published', () => {
    expect(
      evaluateDmarcLiveStatus({ record: null, reportingAddress: ADDR }),
    ).toEqual({
      state: 'NOT_PUBLISHED',
      currentPolicy: null,
      includesReportingAddress: false,
    });
  });

  it('never claims the record is missing when DNS could not be read', () => {
    expect(
      evaluateDmarcLiveStatus({
        record: null,
        reportingAddress: ADDR,
        lookupFailed: true,
      }).state,
    ).toBe('CHECK_FAILED');
  });

  it('flags a record that does not send summaries to our address', () => {
    const r = evaluateDmarcLiveStatus({
      record: 'v=DMARC1; p=quarantine; rua=mailto:me@own.example',
      reportingAddress: ADDR,
    });
    expect(r).toEqual({
      state: 'PUBLISHED_NO_REPORTING_ADDRESS',
      currentPolicy: 'quarantine',
      includesReportingAddress: false,
    });
  });

  it('is active when our address is among several rua destinations (case-insensitive)', () => {
    const r = evaluateDmarcLiveStatus({
      record: `v=DMARC1; p=none; rua=mailto:me@own.example,mailto:${ADDR.toUpperCase()}`,
      reportingAddress: ADDR,
    });
    expect(r.state).toBe('ACTIVE');
    expect(r.includesReportingAddress).toBe(true);
    expect(r.currentPolicy).toBe('none');
  });

  it('does not expect an address when we have none', () => {
    expect(
      evaluateDmarcLiveStatus({
        record: 'v=DMARC1; p=reject',
        reportingAddress: null,
      }),
    ).toEqual({
      state: 'ACTIVE',
      currentPolicy: 'reject',
      includesReportingAddress: false,
    });
  });

  it('treats an unreadable policy as unknown rather than guessing', () => {
    expect(
      evaluateDmarcLiveStatus({
        record: 'v=DMARC1; p=bogus',
        reportingAddress: null,
      }).currentPolicy,
    ).toBeNull();
  });
});
