import type { GatewayProvider } from '@prisma/client';
import type { ChargeRequest, ChargeResult, PaymentGatewayAdapter } from '../gateway.types.js';

/**
 * Bank transfer, local QR, e-wallet and cash. The payer is shown instructions
 * (account details, QR image, wallet number) from the gateway's non-secret
 * `settings`, and a staff member confirms receipt, which then posts the payment.
 */
export class ManualGatewayAdapter implements PaymentGatewayAdapter {
  readonly manual = true;
  constructor(readonly provider: GatewayProvider) {}

  async createCharge(req: ChargeRequest): Promise<ChargeResult> {
    return {
      status: 'PENDING_MANUAL',
      instructions: {
        provider: this.provider,
        reference: req.invoice.number,
        amount: req.invoice.amount.toFixed(2),
        currency: req.invoice.currency,
        ...req.config.settings,
      },
    };
  }
}
