import { Module } from '@nestjs/common';
import { AccountingController } from './accounting.controller.js';
import { FixedAssetsController } from './fixed-assets.controller.js';
import { FixedAssetsService } from './fixed-assets.service.js';
import { LedgerService } from './ledger.service.js';
import { ReportsService } from './reports.service.js';
import { TransactionsController } from './transactions.controller.js';
import { TransactionsService } from './transactions.service.js';
import { TransfersController } from './transfers.controller.js';
import { TransfersService } from './transfers.service.js';

@Module({
  controllers: [AccountingController, TransactionsController, TransfersController, FixedAssetsController],
  providers: [LedgerService, ReportsService, TransactionsService, TransfersService, FixedAssetsService],
  exports: [LedgerService, ReportsService],
})
export class AccountingModule {}
