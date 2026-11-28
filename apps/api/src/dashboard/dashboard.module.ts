import { Module } from '@nestjs/common';
import { DashboardController } from './dashboard.controller.js';
import { DashboardService } from './dashboard.service.js';
import { SearchService } from './search.service.js';

/** Executive dashboard summary and global record search (both permission-filtered per section/resource). */
@Module({
  controllers: [DashboardController],
  providers: [DashboardService, SearchService],
})
export class DashboardModule {}
