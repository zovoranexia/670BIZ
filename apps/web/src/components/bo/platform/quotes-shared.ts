export const QUOTE_STATUSES = ['NEW', 'CONTACTED', 'QUOTED', 'NEGOTIATING', 'WON', 'LOST', 'SPAM'] as const;
export type QuoteStatus = (typeof QUOTE_STATUSES)[number];

/** GET /licensing/quote-requests(/:id): a B2BQuoteRequest row (decimals arrive as strings). */
export interface QuoteRow {
  id: string;
  number: string;
  planId: string | null;
  contactId: string | null;
  companyName: string;
  contactName: string;
  email: string;
  phone: string | null;
  country: string | null;
  industry: string | null;
  employeeCount: number | null;
  userCount: number | null;
  selectedModules: string[];
  addonKeys: string[];
  needsDataMigration: boolean;
  needsGatewayIntegration: boolean;
  needsTraining: boolean;
  desiredBillingInterval: 'MONTHLY' | 'ANNUAL';
  preferredLocale: string;
  message: string | null;
  currencyCode: string;
  estimatedSetupFee: string;
  estimatedHostingFee: string;
  estimateBreakdown: unknown;
  status: QuoteStatus;
  assignedToId: string | null;
  utm: Record<string, string> | null;
  convertedOrderId: string | null;
  createdAt: string;
  updatedAt: string;
  plan: { key: string; name: string; model?: string } | null;
  contact?: { id: string; name: string; email: string } | null;
}
