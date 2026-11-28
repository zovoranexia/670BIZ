import { Module } from '@nestjs/common';
import { AccountingController } from './accounting.controller.js';
import { LedgerService } from './ledger.service.js';
import { ReportsService } from './reports.service.js';

@Module({
  controllers: [AccountingController],
  providers: [LedgerService, ReportsService],
  exports: [LedgerService, ReportsService],
})
export class AccountingModule {}
