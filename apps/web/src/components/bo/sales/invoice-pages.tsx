'use client';

import { InvoiceForm } from './invoice-form';
import { QuoteForm } from './quote-form';
import { RecurringForm } from './recurring-form';

/** "New" screens are the same forms without an id; thin wrappers keep the server pages prop-free. */
export const InvoiceFormNew = () => <InvoiceForm />;
export const QuoteFormNew = () => <QuoteForm />;
export const RecurringFormNew = () => <RecurringForm />;
