import { LEGAL } from '@/lib/legal-config';

/**
 * TEMPLATE legal texts (English). Written from how the product actually behaves (license key and domain
 * binding, update window, managed hosting, payment links, data collected by the public forms). They are not
 * legal advice and have not been reviewed by counsel; `[bracketed]` items are decisions the company must make.
 * Translations are not provided: the legal pages show this English text in every language until counsel
 * supplies reviewed translations.
 */
export interface LegalSection {
  heading: string;
  paragraphs: readonly string[];
}
export interface LegalDocument {
  title: string;
  intro: string;
  sections: readonly LegalSection[];
}

const company = LEGAL.companyName;
const email = LEGAL.contactEmail;

export const TERMS: LegalDocument = {
  title: 'License terms',
  intro: `These terms apply when you buy a 670Biz software license or a managed hosting plan from ${company} through this website. By placing an order you confirm that you have read them and that you are authorised to bind the company you order for.`,
  sections: [
    {
      heading: '1. Plans and what they include',
      paragraphs: [
        'The plan you choose at checkout (for example Self-Hosted Perpetual or Managed Hosting) defines what you receive: the number of production installations, whether the source code and white-label rights are included, the update and support period, and the support level. The plan page and the invoice you receive are the reference for these details.',
        'Prices are shown in US dollars unless the invoice says otherwise. Taxes are added where the law requires them.',
      ],
    },
    {
      heading: '2. Self-hosted perpetual license',
      paragraphs: [
        `${company} grants you a non-exclusive, non-transferable license to install and run the software, and, where the plan includes it, to modify and rebrand it, for your own business operations. The license is perpetual: the software keeps working after your update period ends.`,
        'Your license key is bound to the domains you register in the Client Hub, up to the number of production installations in your plan. Additional installations can be bought as an add-on.',
        '[Restrictions on resale, redistribution and sublicensing to be defined by the company.]',
      ],
    },
    {
      heading: '3. Updates and support',
      paragraphs: [
        'Updates and support are included for the period stated on your plan (12 months unless the plan says otherwise) and can be renewed each year. You can download every release published on or before the last day of your update period.',
        'If you do not renew, the software you already downloaded keeps working. You stop receiving new releases and support until you renew.',
      ],
    },
    {
      heading: '4. Managed hosting',
      paragraphs: [
        'Managed plans consist of a one-time setup and implementation fee and a recurring hosting fee billed monthly or annually. Hosting covers the servers, SSL certificates, monitoring, backups, updates and support described in the plan.',
        '[Service levels, support hours, data location, and the consequences of late payment (suspension, termination) to be defined by the company.]',
        'You remain the owner of the business data you enter. On request and while your subscription is active, we will give you an export of your data.',
      ],
    },
    {
      heading: '5. Orders and payment',
      paragraphs: [
        'After you place an order you receive an invoice with a secure payment link. Your license key is issued automatically once the payment is confirmed. Payments made by bank transfer, local QR or e-wallet are confirmed when we receive the funds. For managed plans we contact you afterwards to schedule the setup.',
        'Card and PayPal payments are processed by the payment provider. We do not see or store your card details.',
        '[Refund and cancellation policy to be defined by the company.]',
      ],
    },
    {
      heading: '6. Your responsibilities',
      paragraphs: [
        'You are responsible for the accuracy of the details you give us, for keeping your license key and account credentials confidential, for the lawful use of the software and for the data you process with it, including your own tax and payroll rules. The sample tax and payroll rates that ship with the software are examples, not advice.',
      ],
    },
    {
      heading: '7. Warranty and liability',
      paragraphs: [
        '[Warranty disclaimer and limitation of liability to be written by counsel.]',
      ],
    },
    {
      heading: '8. Termination',
      paragraphs: [
        `${company} may revoke a license that is used in breach of these terms, for example on domains beyond those your plan allows. [Notice period and remedies to be defined by the company.]`,
      ],
    },
    {
      heading: '9. Changes to these terms',
      paragraphs: [
        'We may update these terms. The version that applies to an order is the one published when you placed it. The date of the last change is shown at the top of this page.',
      ],
    },
    {
      heading: '10. Governing law and contact',
      paragraphs: [
        `These terms are governed by the law of ${LEGAL.governingCountry}. [Dispute resolution and competent courts to be defined by counsel.]`,
        `Questions about these terms: ${email}.`,
      ],
    },
  ],
};

export const PRIVACY: LegalDocument = {
  title: 'Privacy policy',
  intro: `This policy explains what personal data ${company} collects through this website and the 670Biz Client Hub, why, and what you can ask us to do with it. It covers our own site and sales; the businesses that use the 670Biz software are responsible for the data of their own customers and staff.`,
  sections: [
    {
      heading: '1. Data we collect',
      paragraphs: [
        'Quote requests: your name, company, work e-mail, phone or WhatsApp, country, industry, the plan, modules and add-ons you selected, and any message you write.',
        'Orders: the details above plus an optional tax ID and production domain, your payment method choice, and the invoice and license records we create.',
        'Accounts: your e-mail, name and a one-way hash of your password. We never store the password itself.',
        'Technical data: security and audit logs (for example sign-in attempts, IP address and browser) and the e-mails we send you with their delivery status.',
      ],
    },
    {
      heading: '2. Why we use it',
      paragraphs: [
        'To answer your quote request, to take and fulfil your order, to issue and support your license or hosting, to invoice you and collect payment, to keep the service secure and to meet legal obligations.',
        'We contact you about your quote request or order. We send marketing e-mail only where you asked for it and every such message contains an unsubscribe link.',
      ],
    },
    {
      heading: '3. Cookies and local storage',
      paragraphs: [
        'We use one strictly necessary cookie: a secure, HTTP-only cookie that keeps you signed in. Your language and light/dark theme choices are stored in your browser. We do not use advertising cookies.',
        '[List any analytics tools here if you add them, and describe how consent is obtained.]',
      ],
    },
    {
      heading: '4. Who receives your data',
      paragraphs: [
        'Payment providers (for example Stripe and PayPal) process card and wallet payments under their own policies. Our e-mail delivery provider sends our messages. Hosting and infrastructure providers store the data on our behalf. We do not sell personal data.',
        '[Name the actual providers, their locations and any international transfer safeguards.]',
      ],
    },
    {
      heading: '5. How long we keep it',
      paragraphs: [
        '[Retention periods to be defined by the company: for example quote requests, accounting records (usually fixed by tax law), logs.]',
      ],
    },
    {
      heading: '6. Security',
      paragraphs: [
        'Passwords are hashed, payment-gateway credentials and vault entries are encrypted at rest, traffic uses HTTPS, and access to data is limited by role. No system is perfectly secure; tell us at once if you suspect a problem.',
      ],
    },
    {
      heading: '7. Your rights',
      paragraphs: [
        `You can ask us to access, correct, export or delete your personal data, and to stop contacting you, by writing to ${email}. Some records, such as invoices, we must keep by law. [Add the rights and the supervisory authority that apply under the governing law.]`,
      ],
    },
    {
      heading: '8. Changes and contact',
      paragraphs: [
        `We may update this policy; the date of the last change is shown at the top of this page. Contact: ${email}.`,
      ],
    },
  ],
};
