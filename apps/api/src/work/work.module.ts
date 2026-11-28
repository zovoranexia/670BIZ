import { Module } from '@nestjs/common';
import { InvoicingModule } from '../invoicing/invoicing.module.js';
import { BillingService } from './billing.service.js';
import { CalendarController } from './calendar.controller.js';
import { CalendarService } from './calendar.service.js';
import { ContractsController } from './contracts.controller.js';
import { ContractsService } from './contracts.service.js';
import { ProjectsController } from './projects.controller.js';
import { ProjectsService } from './projects.service.js';
import { TasksController } from './tasks.controller.js';
import { TasksService } from './tasks.service.js';
import { TimeController } from './time.controller.js';
import { TimeService } from './time.service.js';
import { VaultController } from './vault.controller.js';
import { VaultService } from './vault.service.js';

/** Projects, milestones, tasks, time entries + timer, billing from time, calendar, contracts, encrypted vault. */
@Module({
  imports: [InvoicingModule],
  controllers: [ProjectsController, TasksController, TimeController, CalendarController, ContractsController, VaultController],
  providers: [ProjectsService, TasksService, TimeService, BillingService, CalendarService, ContractsService, VaultService],
  exports: [ProjectsService, TasksService, TimeService, ContractsService],
})
export class WorkModule {}
