/** Mirrors backend/src/modules/done-for-you/domain/dfy-scope.ts; the server enforces the cap. */
export const DFY_MAX_PLATFORMS = 2;

export const DFY_PLATFORM_OPTIONS: ReadonlyArray<{
  id: string;
  label: string;
}> = [
  { id: "SHOPIFY", label: "Shopify" },
  { id: "KLAVIYO", label: "Klaviyo" },
  { id: "MAILCHIMP", label: "Mailchimp" },
  { id: "GOOGLE_WORKSPACE", label: "Google Workspace" },
  { id: "MICROSOFT_365", label: "Microsoft 365" },
  { id: "SENDGRID", label: "SendGrid" },
  { id: "BREVO", label: "Brevo" },
  { id: "POSTMARK", label: "Postmark" },
  { id: "AMAZON_SES", label: "Amazon SES" },
  { id: "MAILGUN", label: "Mailgun" },
  { id: "HUBSPOT", label: "HubSpot" },
  { id: "ZENDESK", label: "Zendesk" },
  { id: "OTHER", label: "Other" },
];

export const platformLabel = (id: string) =>
  DFY_PLATFORM_OPTIONS.find((p) => p.id === id)?.label ?? id;
