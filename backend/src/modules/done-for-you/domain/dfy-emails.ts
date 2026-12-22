import type { DoneForYouEmailKind } from '../../../infrastructure/queue/queue.types';

/**
 * Customer emails for Done for You (pure). They never include staff notes, DNS record values or
 * credentials: details stay on the order page behind sign-in.
 */
export interface DfyEmailInput {
  kind: DoneForYouEmailKind;
  domain: string;
  orderUrl: string;
  /** FOLLOW_UP_RESULT only. */
  followUp?: {
    afterScore: number | null;
    followUpScore: number | null;
    regressed: boolean;
  };
}

export interface DfyEmail {
  subject: string;
  textBody: string;
}

const FOOTER = [
  '',
  'Done for You is a one-time service. It does not include ongoing monitoring.',
  'We will never ask for your passwords, API keys or recovery codes.',
];

export function buildDfyEmail(input: DfyEmailInput): DfyEmail {
  const { domain, orderUrl } = input;
  const link = `View your order: ${orderUrl}`;
  switch (input.kind) {
    case 'ORDER_RECEIVED':
      return {
        subject: `We have received your Done for You order for ${domain}`,
        textBody: [
          `Thank you. Your payment for ${domain} is confirmed and your order is in our queue.`,
          '',
          'What happens next:',
          '- We review your latest scan and confirm the platforms in scope (up to 2).',
          '- We will tell you what we need from you, such as DNS access or platform details.',
          '- Typically 2 to 3 business days of our working time once we have DNS access and your platform details. This excludes time waiting for you, for third-party platform verification or for DNS propagation.',
          '',
          link,
          ...FOOTER,
        ].join('\n'),
      };
    case 'IN_PROGRESS':
      return {
        subject: `We have started work on ${domain}`,
        textBody: [
          `Work on your Done for You order for ${domain} is now in progress.`,
          'We will email you if we need anything from you, and again once handover is ready.',
          '',
          link,
          ...FOOTER,
        ].join('\n'),
      };
    case 'AWAITING_ACCESS':
      return {
        subject: `We need DNS access to continue with ${domain}`,
        textBody: [
          `We are ready to start on ${domain} but need access to your DNS before we can make any change.`,
          'Please open your order for the details, and tell us where your DNS is hosted.',
          '',
          link,
          ...FOOTER,
        ].join('\n'),
      };
    case 'AWAITING_CUSTOMER':
      return {
        subject: `We need something from you to continue with ${domain}`,
        textBody: [
          `Your Done for You job for ${domain} is waiting for a reply or action from you.`,
          'Please open your order to see what we need.',
          '',
          'If we do not hear back, we will remind you and then close the job after a period of inactivity.',
          '',
          link,
          ...FOOTER,
        ].join('\n'),
      };
    case 'DONE':
      return {
        subject: `Your Done for You work on ${domain} is complete`,
        textBody: [
          `The agreed work on ${domain} is complete. Your completion report, with a before and after scan comparison and the list of fixes made, is on your order.`,
          '',
          'About 7 days from now we will run one follow-up scan and email you the result.',
          'Some steps may need to be confirmed in your sending platform. The report lists anything still outstanding.',
          '',
          link,
          ...FOOTER,
        ].join('\n'),
      };
    case 'CANCELED':
      return {
        subject: `Your Done for You job for ${domain} has been closed`,
        textBody: [
          `Your Done for You job for ${domain} has been closed. No further work will be done on it.`,
          'If you paid and think you are owed a refund, reply to this email or contact support. Refunds are handled by our team and are not automatic.',
          '',
          link,
          ...FOOTER,
        ].join('\n'),
      };
    case 'STALE_REMINDER_1':
    case 'STALE_REMINDER_2':
      return {
        subject: `Reminder: we are still waiting on you for ${domain}`,
        textBody: [
          `Your Done for You job for ${domain} is on hold until we hear from you.`,
          'Please open your order to see what we need.',
          '',
          input.kind === 'STALE_REMINDER_2'
            ? 'This is our final reminder. If we do not hear from you, we will close the job after 30 days of inactivity.'
            : 'If we still have not heard from you after a further period, we will remind you again and then close the job.',
          '',
          link,
          ...FOOTER,
        ].join('\n'),
      };
    case 'CLOSED_INACTIVE':
      return {
        subject: `Your Done for You job for ${domain} was closed after 30 days of inactivity`,
        textBody: [
          `We have closed your Done for You job for ${domain} because we did not receive what we needed within 30 days. No further work will be done on it.`,
          'If you would like to continue, or you think you are owed a refund, reply to this email or contact support. Refunds are handled by our team and are not automatic.',
          '',
          link,
          ...FOOTER,
        ].join('\n'),
      };
    case 'REFUND_PROCESSED':
      return {
        subject: `A refund for your Done for You order for ${domain} has been processed`,
        textBody: [
          `A refund for your Done for You order for ${domain} has been processed by our payments provider. It can take 5 to 10 business days to appear on your statement.`,
          'If the whole order was refunded, no further work will be done on it. If only part was refunded, your job carries on unless we tell you otherwise.',
          '',
          link,
          ...FOOTER,
        ].join('\n'),
      };
    case 'FOLLOW_UP_RESULT': {
      const f = input.followUp;
      let scoreLine = 'The follow-up scan could not produce a score.';
      if (f && f.followUpScore !== null) {
        scoreLine =
          f.afterScore !== null
            ? `Your email health score is ${f.followUpScore}, compared with ${f.afterScore} when we finished.`
            : `Your email health score is ${f.followUpScore}.`;
      }
      return {
        subject: f?.regressed
          ? `Follow-up scan for ${domain}: a change needs attention`
          : `Follow-up scan for ${domain}`,
        textBody: [
          `We ran the follow-up scan on ${domain} that we promised after completing your work.`,
          scoreLine,
          ...(f?.regressed
            ? [
                '',
                'The score is lower than when we finished. This often means a DNS record or sending platform was changed afterwards. Done for You does not cover new work after handover, but reply to this email and we will tell you what we see.',
              ]
            : []),
          '',
          link,
          ...FOOTER,
        ].join('\n'),
      };
    }
  }
}

/** Job statuses that should email the customer, mapped to the email kind. */
export function emailKindForStatus(
  status: string,
): Extract<
  DoneForYouEmailKind,
  'IN_PROGRESS' | 'AWAITING_ACCESS' | 'AWAITING_CUSTOMER' | 'DONE' | 'CANCELED'
> | null {
  switch (status) {
    case 'IN_PROGRESS':
    case 'AWAITING_ACCESS':
    case 'AWAITING_CUSTOMER':
    case 'DONE':
    case 'CANCELED':
      return status;
    default:
      return null;
  }
}
