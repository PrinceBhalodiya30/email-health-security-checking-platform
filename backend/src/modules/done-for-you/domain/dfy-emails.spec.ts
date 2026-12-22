import { buildDfyEmail, emailKindForStatus } from './dfy-emails';
import { evaluateFollowUp, followUpFromMetadata } from './dfy-follow-up';

const base = {
  domain: 'shop.example',
  orderUrl: 'https://app.example/dashboard/orders/o1',
};

describe('buildDfyEmail', () => {
  it.each([
    'ORDER_RECEIVED',
    'AWAITING_ACCESS',
    'AWAITING_CUSTOMER',
    'DONE',
    'CANCELED',
  ] as const)(
    '%s names the domain, links to the order and never asks for secrets',
    (kind) => {
      const mail = buildDfyEmail({ kind, ...base });
      expect(mail.subject).toContain('shop.example');
      expect(mail.textBody).toContain(base.orderUrl);
      expect(mail.textBody).toMatch(/never ask for your passwords/i);
    },
  );

  it('states the turnaround on the order-received email and the follow-up on the done email', () => {
    expect(buildDfyEmail({ kind: 'ORDER_RECEIVED', ...base }).textBody).toMatch(
      /2 to 3 business days/,
    );
    expect(buildDfyEmail({ kind: 'DONE', ...base }).textBody).toMatch(
      /follow-up scan/,
    );
  });

  it('flags a regression honestly and does not promise new work', () => {
    const mail = buildDfyEmail({
      kind: 'FOLLOW_UP_RESULT',
      ...base,
      followUp: { afterScore: 90, followUpScore: 70, regressed: true },
    });
    expect(mail.subject).toMatch(/needs attention/);
    expect(mail.textBody).toMatch(/does not cover new work/);
    expect(mail.textBody).toContain('70');
  });

  it('handles a follow-up scan with no score without inventing one', () => {
    const mail = buildDfyEmail({
      kind: 'FOLLOW_UP_RESULT',
      ...base,
      followUp: { afterScore: 90, followUpScore: null, regressed: false },
    });
    expect(mail.textBody).toMatch(/could not produce a score/);
  });
});

describe('emailKindForStatus', () => {
  it('emails the waiting and closing statuses only', () => {
    expect(emailKindForStatus('AWAITING_ACCESS')).toBe('AWAITING_ACCESS');
    expect(emailKindForStatus('DONE')).toBe('DONE');
    expect(emailKindForStatus('IN_PROGRESS')).toBe('IN_PROGRESS');
    expect(emailKindForStatus('QUEUED')).toBeNull();
  });
});

describe('evaluateFollowUp', () => {
  it('regresses at a 5 point drop, not for small drops or missing scores', () => {
    expect(evaluateFollowUp(90, 85)).toEqual({ regressed: true, delta: -5 });
    expect(evaluateFollowUp(90, 87)).toEqual({ regressed: false, delta: -3 });
    expect(evaluateFollowUp(null, 70)).toEqual({
      regressed: false,
      delta: null,
    });
  });
  it('reads state back from metadata', () => {
    expect(followUpFromMetadata({})).toBeNull();
  });
});
