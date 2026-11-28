import { Module } from '@nestjs/common';
import { AudienceService } from './audience.service.js';
import { CampaignsService } from './campaigns.service.js';
import { MessageDeliveryService } from './delivery.service.js';
import { MarketingController } from './marketing.controller.js';
import { PublicMarketingController } from './public-marketing.controller.js';
import { TemplatesService } from './templates.service.js';
import { UnsubscribeService } from './unsubscribe.service.js';

/** Message templates, campaigns (segment -> queued e-mail with per-recipient status) and the public unsubscribe endpoint. */
@Module({
  controllers: [MarketingController, PublicMarketingController],
  providers: [AudienceService, CampaignsService, MessageDeliveryService, TemplatesService, UnsubscribeService],
  exports: [CampaignsService, TemplatesService],
})
export class MarketingModule {}
